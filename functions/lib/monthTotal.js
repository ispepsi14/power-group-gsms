// !ยอดเดือน — ยอดอนุมัติเดือนนี้ (1..วันนี้) เทียบช่วงเดียวกันของเดือนก่อน (spec docs/specs/line-bot-more-commands.md F1 · MB1 · MS-S2)
//
// กติกา (ห้ามถอด):
//  - อ่านอย่างเดียว + เขียนได้เอกสารเดียว lineBotState/apprMonth_<YYYYMMDD> (set ทั้งก้อน · มี expireAt · ตัวเลข + jobId เท่านั้น
//    ห้ามทะเบียน/รุ่น/ชื่อ/เบอร์) · ห้ามแตะธง apprQuota_* · ไม่ push
//  - cache รายวันร่วมทุกกลุ่ม: สร้างครั้งแรกของวัน (query ใบงานต่อสาขา 1 ครั้ง) · ครั้งต่อไป = อ่าน cache 1 + สมุดวันนี้ 1/สาขา
//    cache เก็บ (ก) เดือนก่อนช่วง 1..d (ปิดแล้ว) (ข) เดือนนี้ "ถึงเมื่อวาน" + jobId ที่นับแล้วก่อนวันนี้ (ค) "วันนี้" จากใบงาน
//    ส่วน "วันนี้" = (ค) + สมุด apprDay_ (approved) · ตัด jobId ที่นับแล้วออก (1 ใบนับครั้งเดียว)
//    (ค) สร้างพร้อม cache แล้วรีเฟรชเมื่อเก่ากว่า TODAY_TTL_MS: query where('status','in',ขั้นซ่อมในร้าน) ต่อสาขา
//    = จับใบที่ข้ามปุ่มอนุมัติไป repairing/aligning/ready วันนี้ · ใบที่ไปถึง delivered ภายในวันเดียวโดยไม่ผ่าน
//    การรีเฟรช จะเข้าตอนสร้าง cache พรุ่งนี้ (นับในวันที่ถูกต้องเพราะใช้วันของเหตุการณ์แรก)
//    ใบที่แก้ราคา/ลบหลังสร้าง cache เห็นผลพรุ่งนี้ (เชิงอรรถในการ์ด)
//  - query: where('createdAt','>=',ISO).select(ฟิลด์เงิน).limit(MAX_ROWS+1) = ดัชนีฟิลด์เดี่ยว (MB2) · เกินเพดาน = truncated
//  - นับใบ (spec ข้อ 7 เจ้าของตอบ 11 ธ.ค.): วันไทยของเหตุการณ์แรกใน { approved ที่ท้ายวันนั้นยัง approved (MC4),
//    repairing, aligning, ready, delivered } · ไม่มีเหตุการณ์ในกลุ่มนี้ (carout/rejected ล้วน) / ใบลบ = ไม่นับ
//    bad = นับคันไม่นับเงิน · kind n (ราคา 0) = นับคัน (เคลม) ไม่เพิ่มเงิน
//  - เขียน cache ล้ม = ยังตอบได้ (ครั้งหน้าสร้างใหม่) · อ่านล้ม = throw ให้ผู้เรียกตอบ dbDown
'use strict';
const fs = require('fs'), path = require('path');
const C = require('./approvalCore.js');
const F = require('./approvalFormat.js');
const { branchName, BRANCH_NAMES } = require('./approvalConfig.js');

const CACHE_VERSION = 2;                      // 2 = วิธีนับข้อ 7 + ส่วน "วันนี้" จากใบงาน (cache v1 ของวันนี้ถูกสร้างใหม่)
const MAX_ROWS = 3000;
const TODAY_TTL_MS = 10 * 60000;              // รีเฟรชส่วน "วันนี้" ไม่ถี่กว่า 10 นาที (ร่วมทุกกลุ่ม)
const REPAIR_STATUSES = ['repairing', 'aligning', 'ready', 'delivered'];
const TODAY_STATUSES = ['repairing', 'aligning', 'ready'];   // ขั้นซ่อมที่รถยังอยู่ในร้าน (ชุดจำกัด · ไม่ query delivered ทั้งหมด)
const LOOKBACK_DAYS = 90;                     // ใบที่สร้างก่อนเดือนก่อนแต่เพิ่งอนุมัติ (ใบค้างนาน)
const DAY_MS = 86400000;
const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
// ฟิลด์ที่ใช้คิดเงิน + วันอนุมัติเท่านั้น · ไม่มี customer* / vehicleId / ทะเบียน / signatures
const MONTH_FIELDS = ['status', 'deletedAt', 'createdAt', 'statusHistory', 'partsNeeded', 'discountType', 'discountValue', 'priceEstimate'];

const pad2 = x => String(x).padStart(2, '0');
const r2 = x => Math.round(x * 100) / 100;
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const col = (db, b, c) => b === 'donmueang' ? db.collection(c) : db.collection('branches').doc(b).collection(c);
function shiftKey(k, days){
  const p = String(k).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}
function dayExpire(dayKey){ return new Date(Date.parse(dayKey + 'T00:00:00+07:00') + 3 * DAY_MS); }

// ช่วงเดือนนี้ 1..d · เดือนก่อน 1..min(d, วันสุดท้ายของเดือนก่อน)
function monthRanges(today){
  const [y, m, d] = today.split('-').map(Number);
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const pd = Math.min(d, new Date(Date.UTC(py, pm, 0)).getUTCDate());
  return { d, curFrom: y + '-' + pad2(m) + '-01', prevFrom: py + '-' + pad2(pm) + '-01', prevTo: py + '-' + pad2(pm) + '-' + pad2(pd),
    title: 'ยอดเดือน ' + MONTHS[m - 1] + ' ' + String(y + 543).slice(-2), monthShort: MONTHS[m - 1],
    curLabel: '1–' + d + ' ' + MONTHS[m - 1], prevLabel: '1–' + pd + ' ' + MONTHS[pm - 1] };
}

const zero = () => ({ total: 0, count: 0, claim: 0, bad: 0 });
function addEntry(z, e){
  z.count++;
  if(e.bad){ z.bad++; return; }
  z.total = r2(z.total + (Number(e.amt) || 0));
  if(e.kind === 'n') z.claim++;
}
function sumZ(list){
  const z = zero();
  list.forEach(x => { z.total = r2(z.total + x.total); z.count += x.count; z.claim += x.claim; z.bad += x.bad; });
  return z;
}
const validZ = z => !!z && ['total', 'count', 'claim', 'bad'].every(k => Number.isFinite(z[k]));

// วันไทยของเหตุการณ์แรกที่ "ลูกค้าตกลงซ่อม" · '' = ไม่นับ (ใบลบ / ไม่มีเหตุการณ์ในกลุ่มนี้)
// approved นับเฉพาะวันที่ท้ายวันยัง approved (approved แล้ว rejected วันเดียวกัน = ไม่ใช่เหตุการณ์ · MC4)
function firstDay(j, S){
  if(!j || j.deletedAt || !Array.isArray(j.statusHistory)) return '';
  let best = '';
  const ok = {};
  j.statusHistory.forEach(h => {
    if(!h) return;
    const isRepair = REPAIR_STATUSES.indexOf(h.status) >= 0;
    if(!isRepair && h.status !== 'approved') return;
    const k = C.thaiDayKey(h.changedAt);
    if(!k || (best && k >= best)) return;
    if(!isRepair){
      if(!own(ok, k)){ const e = C.approvalEntry(j, k, S); ok[k] = !!e && e.ar === 'approved'; }
      if(!ok[k]) return;
    }
    best = k;
  });
  return best;
}
const entryOf = (j, S) => { const a = C.jobAmount(j, S); return { amt: a.amt, kind: a.kind, bad: !!a.bad }; };

// ใบที่เหตุการณ์แรกอยู่ใน [from, to] · 1 ใบนับครั้งเดียว
function countRange(rows, from, to, S){
  const z = zero(), ids = [];
  if(to < from) return { z, ids };
  rows.forEach(j => {
    const k = firstDay(j, S);
    if(!k || k < from || k > to) return;
    addEntry(z, C.jobAmount(j, S));
    ids.push(j.id);
  });
  return { z, ids };
}

const validEntry = e => !!e && typeof e === 'object' && Number.isFinite(e.amt) && ['p', 'e', 'n'].indexOf(e.kind) >= 0 && typeof e.bad === 'boolean';
function cacheUsable(c, branches){
  if(!c || c.v !== CACHE_VERSION || !Array.isArray(c.list) || c.list.join(',') !== branches.join(',') || !c.b) return false;
  return branches.every(b => own(c.b, b) && validZ(c.b[b].cur) && validZ(c.b[b].prev) && Array.isArray(c.b[b].ids)
    && !!c.b[b].today && typeof c.b[b].today === 'object' && Object.keys(c.b[b].today).every(id => validEntry(c.b[b].today[id])));
}

// ใบที่เหตุการณ์แรก = วันนี้ -> { jobId: {amt, kind, bad} } (ตัวเลข + jobId เท่านั้น)
function todayMap(jobs, today, S, into){
  const m = into || {};
  jobs.forEach(j => { if(j && j.id && firstDay(j, S) === today) m[j.id] = entryOf(j, S); });
  return m;
}

async function buildCache(db, branches, today, R, S, nowIso, manual){
  const co = manual ? manual.cutoff : '0000-00-00';
  const look = new Date(Date.parse(R.prevFrom + 'T00:00:00+07:00') - LOOKBACK_DAYS * DAY_MS).toISOString();
  const qs = await Promise.all(branches.map(b =>
    col(db, b, 'jobs').where('createdAt', '>=', look).select(...MONTH_FIELDS).limit(MAX_ROWS + 1).get()));
  const cache = { v: CACHE_VERSION, mv: manual ? manual.cutoff.replace(/-/g, '') : '', day: today, list: branches.slice(), b: {}, todayAt: nowIso, expireAt: dayExpire(today) };
  let rows = 0;
  branches.forEach((b, i) => {
    let docs = qs[i].docs || [];
    const truncated = docs.length > MAX_ROWS;
    if(truncated) docs = docs.slice(0, MAX_ROWS);
    rows += docs.length;
    const jobs = docs.map(d => Object.assign({ id: d.id }, d.data()));
    const yest = shiftKey(today, -1);
    const cur = countRange(jobs, R.curFrom > co ? R.curFrom : co, yest, S), prev = countRange(jobs, R.prevFrom > co ? R.prevFrom : co, R.prevTo, S);
    // ids = ทุกใบที่เหตุการณ์แรกก่อนวันนี้ (ในช่วงที่ query) -> สมุดวันนี้/รีเฟรชวันนี้ ไม่นับซ้ำ (1 ใบนับครั้งเดียว)
    const ids = countRange(jobs, '0000-00-00', yest, S).ids;
    cache.b[b] = { cur: cur.z, prev: prev.z, ids, today: todayMap(jobs, today, S), truncated };
  });
  return { cache, rows };
}

// รีเฟรชส่วน "วันนี้" จากใบที่อยู่ในขั้นซ่อม (ชุดจำกัด) · เพิ่มเข้า today เดิม (ไม่ลบ = ใบที่ส่งมอบไปแล้วยังนับ)
async function refreshToday(db, branches, cache, today, nowIso, S){
  const qs = await Promise.all(branches.map(b =>
    col(db, b, 'jobs').where('status', 'in', TODAY_STATUSES).select(...MONTH_FIELDS).limit(MAX_ROWS + 1).get()));
  const next = Object.assign({}, cache, { b: {}, todayAt: nowIso });
  let rows = 0;
  branches.forEach((b, i) => {
    let docs = qs[i].docs || [];
    const truncated = docs.length > MAX_ROWS;
    if(truncated) docs = docs.slice(0, MAX_ROWS);
    rows += docs.length;
    const counted = new Set(cache.b[b].ids);
    const jobs = docs.map(d => Object.assign({ id: d.id }, d.data())).filter(j => !counted.has(j.id));
    const m = Object.assign({}, cache.b[b].today);
    jobs.forEach(j => { if(j && j.id && own(m, j.id) && firstDay(j, S) !== today) delete m[j.id]; });   // ใบที่เปลี่ยนไป (เช่น ลบ) ออก
    next.b[b] = Object.assign({}, cache.b[b], { today: todayMap(jobs, today, S, m),
      truncated: cache.b[b].truncated === true || truncated });
  });
  return { cache: next, rows };
}

// -> { now, today, R, sections: [{ b, branchName, cur, prev, truncated }], truncated, rows, cached }
async function readMonth(db, branches, n, S, manual){
  const today = C.thaiDayKey(n), R = monthRanges(today), did = C.dayId(today);
  const state = id => db.collection('lineBotState').doc(id);
  const cref = state('apprMonth_' + did);
  const snaps = await Promise.all([cref.get()].concat(branches.map(b => state('apprDay_' + b + '_' + did).get())));
  let cache = snaps[0].exists ? snaps[0].data() : null, rows = 0;
  const cached = cacheUsable(cache, branches) && cache.mv === (manual ? manual.cutoff.replace(/-/g, '') : '');
  const nowIso = new Date(n instanceof Date ? n.getTime() : n).toISOString();   // n = Date หรือ ms
  if(!cached){
    const built = await buildCache(db, branches, today, R, S, nowIso, manual);
    cache = built.cache; rows = built.rows;
    try { await cref.set(cache); } catch(e){ /* ตอบได้อยู่ · ครั้งหน้าสร้างใหม่ */ }
  } else {
    const at = Date.parse(cache.todayAt);
    if(!(Date.parse(nowIso) - at < TODAY_TTL_MS && Date.parse(nowIso) >= at)){
      const fr = await refreshToday(db, branches, cache, today, nowIso, S);   // อ่านล้ม = throw -> dbDown (เหมือนสร้าง cache)
      cache = fr.cache; rows = fr.rows;
      try { await cref.set(cache); } catch(e){ /* ตอบได้อยู่ · ครั้งหน้ารีเฟรชใหม่ */ }
    }
  }
  const sections = branches.map((b, i) => {
    const c = cache.b[b], cur = Object.assign({}, c.cur), counted = new Set(c.ids);
    const pre = manual && today < manual.cutoff;
    const tmap = pre ? {} : (c.today || {});
    Object.keys(tmap).forEach(id => { if(!counted.has(id) && validEntry(tmap[id])){ addEntry(cur, tmap[id]); counted.add(id); } });
    const led = snaps[i + 1].exists ? (snaps[i + 1].data() || {}) : {};
    const jobs = !pre && led.jobs && typeof led.jobs === 'object' ? led.jobs : {};
    Object.keys(jobs).forEach(id => {
      const e = jobs[id];
      if(e && e.ar === 'approved' && !e.del && !counted.has(id)){ addEntry(cur, e); counted.add(id); }
    });
    let prev = Object.assign({}, c.prev), cz = cur;
    if(manual){
      const dayBefore = shiftKey(manual.cutoff, -1);
      if(R.curFrom < manual.cutoff) cz = sumZ([cur, manualZ(manual, b, R.curFrom, today < dayBefore ? today : dayBefore)]);
      if(R.prevFrom < manual.cutoff) prev = sumZ([prev, manualZ(manual, b, R.prevFrom, R.prevTo < dayBefore ? R.prevTo : dayBefore)]);
    }
    return { b, branchName: branchName(b), cur: cz, prev, truncated: c.truncated === true };
  });
  return { hidePrev: !!manual && manual.cutoff.slice(0, 7) === today.slice(0, 7), now: n, today, R, sections, truncated: sections.some(s => s.truncated), rows, cached };
}

// เปลี่ยนแปลงเทียบเดือนก่อน (ใบรวม/ใบสาขา) · short = บรรทัดย่อยใต้ชื่อสาขา
function change(cur, prev, S){
  if(!(prev.total > 0)) return 'เดือนก่อนไม่มียอด';
  const d = r2(cur.total - prev.total);
  if(!d) return 'เท่าเดิม';
  const p = Math.round(Math.abs(d) / prev.total * 100);
  return d > 0 ? '▲ +' + p + '% (+' + F.fmtBaht(d, S) + ')' : '▼ −' + p + '% (−' + F.fmtBaht(-d, S) + ')';
}
function changeShort(cur, prev){
  if(!(prev.total > 0)) return 'เดือนก่อนไม่มียอด';
  const d = r2(cur.total - prev.total);
  if(!d) return 'เท่าเดิม';
  return (d > 0 ? '▲ +' : '▼ −') + Math.round(Math.abs(d) / prev.total * 100) + '% จากเดือนก่อน';
}
const monthSum = (r, k) => sumZ(r.sections.map(s => s[k]));

function monthAlt(r, S){
  const a = monthSum(r, 'cur'), p = monthSum(r, 'prev');
  return 'ยอดเดือน ' + r.R.monthShort + ' ถึง ' + r.R.d + ' · รวม ' + F.fmtBaht(a.total, S) + ' (' + a.count + ' คัน)' + (r.hidePrev ? '' : ' · เดือนก่อน ' + F.fmtBaht(p.total, S));
}
function monthText(r, S){
  const L = [r.R.title + ' · ' + r.R.curLabel];
  r.sections.forEach(s => L.push('สาขา' + s.branchName + ' ' + F.fmtBaht(s.cur.total, S) + ' (' + s.cur.count + ' คัน)' + (r.hidePrev ? '' : ' · ' + changeShort(s.cur, s.prev))));
  const a = monthSum(r, 'cur'), p = monthSum(r, 'prev');
  L.push('รวม ' + F.fmtBaht(a.total, S) + ' (' + a.count + ' คัน)');
  if(!r.hidePrev) L.push('เดือนก่อน (' + r.R.prevLabel + ') ' + F.fmtBaht(p.total, S) + ' (' + p.count + ' คัน)');
  if(r.truncated) L.push('ข้อมูลเกินเพดาน ตัวเลขอาจไม่ครบ');
  return L.join('\n');
}


const DAYKEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MANUAL_BRANCH_RE = /^[a-z0-9]{1,40}$/;   // เท่ากับ BRANCH_ID_RE ใน approvalConfig.js · คีย์สาขาที่ไม่รู้จัก = ตัดทิ้งเงียบ ๆ
function parseManual(raw){
  if(!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if(typeof raw.cutoff !== 'string' || !DAYKEY.test(raw.cutoff)) return null;
  if(!raw.days || typeof raw.days !== 'object' || Array.isArray(raw.days)) return null;
  const days = Object.create(null);
  for(const k of Object.keys(raw.days)){
    if(!DAYKEY.test(k)) return null;
    const d = raw.days[k]; if(!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const o = Object.create(null);
    for(const b of Object.keys(d)){
      if(!MANUAL_BRANCH_RE.test(b) || !own(BRANCH_NAMES, b)) continue;
      const e = d[b];
      if(!e || typeof e !== 'object' || !Number.isInteger(e.n) || !Number.isInteger(e.claim) || !Number.isFinite(e.amt)
        || e.n < 0 || e.claim < 0 || e.claim > e.n || e.amt < 0) return null;
      o[b] = { n: e.n, claim: e.claim, amt: e.amt };
    }
    if(k < raw.cutoff) days[k] = o;      // วัน >= cutoff ไม่ใช้
  }
  return { cutoff: raw.cutoff, days };
}
function loadManualFile(){
  try { return parseManual(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'month-manual.json'), 'utf8'))); } catch(e){ return null; }
}
function manualZ(m, b, from, to){
  const z = zero();
  Object.keys(m.days).forEach(k => { if(k < from || k > to) return; const e = m.days[k][b]; if(!e) return;
    z.count += e.n; z.claim += e.claim; z.total = r2(z.total + e.amt); });
  return z;
}
module.exports = { parseManual, loadManualFile, MONTH_FIELDS, MAX_ROWS, monthRanges, readMonth, change, changeShort, monthSum, monthAlt, monthText };
