// สมุดยอดอนุมัติรายวันต่อสาขา + ประกอบ MSG-A (backend.md ข้อ 1.3 / 4 · UX U3) · pure ไม่มี I/O
//
// สมุด = lineBotState/apprDay_{branch}_{YYYYMMDD}
//   { kind:'apprDay', branch, day, jobs: { [jobId]: { ar, amt, kind, bad, del, at, src, sent } }, lastSentAt, updatedAt, expireAt }
//  - ยอดรวมคิดใหม่จากแผนที่ทุกครั้ง ห้าม += (trigger ยิงซ้ำได้ · spec 3.2)
//  - src = updateTime ของ event (กัน event มาช้ากว่าของใหม่) · sent = ISO ตอนถูกนับเข้ารอบส่ง หรือ null
//  - ใบเดิมแก้ได้ทุกฟิลด์ยกเว้น sent -> 1 ใบ × 1 วัน แจ้งได้ครั้งเดียว (AC-3, AC-4 · S-16)
//  - ไม่เกิน 500 ใบต่อสาขาต่อวัน (security ข้อ 6) · ไม่มีทะเบียน / ชื่อ / เบอร์ (S-8)
'use strict';
const F = require('./approvalFormat.js');
const { fmtThaiTime } = require('./dates.js');
const { CLAIM, approvedAmt } = require('./approvalFlex.js');

const LEDGER_MAX_JOBS = 500;
const ENTRY_FIELDS = ['ar', 'amt', 'kind', 'bad', 'del', 'at'];
const LINE_TEXT_MAX = 5000;
const MAX_MESSAGES = 2;
const DUE_SLACK_MS = 60000;                   // เผื่อ cron ที่คลาดเล็กน้อย

const clone = v => JSON.parse(JSON.stringify(v));

function emptyLedger(branch, day){
  return { kind: 'apprDay', branch, day, jobs: {}, lastSentAt: null, updatedAt: null };
}

function pickEntry(entry, src, sent){
  const x = { src, sent };
  ENTRY_FIELDS.forEach(k => { x[k] = entry[k]; });
  return x;
}

// -> { ledger, changed, full? } · ไม่แก้ ledger ที่ส่งเข้ามา
function applyEntry(ledger, jobId, entry, srcTime, nowIso){
  const L = ledger ? clone(ledger) : emptyLedger('', '');
  L.jobs = L.jobs && typeof L.jobs === 'object' ? L.jobs : {};
  const cur = Object.prototype.hasOwnProperty.call(L.jobs, jobId) ? L.jobs[jobId] : null;
  if(cur && cur.src && srcTime < cur.src) return { ledger: L, changed: false };      // event มาช้า (Eventarc ไม่เรียงลำดับ)
  if(entry === null){
    if(!cur) return { ledger: L, changed: false };
    delete L.jobs[jobId];
    return { ledger: L, changed: true };
  }
  if(cur){
    if(ENTRY_FIELDS.every(k => cur[k] === entry[k])) return { ledger: L, changed: false };
    L.jobs[jobId] = pickEntry(entry, srcTime, cur.sent == null ? null : cur.sent);
    return { ledger: L, changed: true };
  }
  if(Object.keys(L.jobs).length >= LEDGER_MAX_JOBS) return { ledger: L, changed: false, full: true };
  L.jobs[jobId] = pickEntry(entry, srcTime, null);
  return { ledger: L, changed: true };
}

// total = Σ amt (approved, ไม่ลบ, ไม่ bad) · count = approved ไม่ลบ (รวมใบไม่มีราคา) · noPrice = kind n
// pending = approved ไม่ลบ ยังไม่ส่ง เรียงตาม at เก่า -> ใหม่
function ledgerTotals(ledger){
  const jobs = (ledger && ledger.jobs) || {};
  let total = 0, count = 0, noPrice = 0;
  const pending = [];
  Object.keys(jobs).forEach(id => {
    const e = jobs[id];
    if(!e || e.ar !== 'approved' || e.del) return;
    count++;
    if(!e.bad) total += Number(e.amt) || 0;
    if(e.kind === 'n') noPrice++;
    if(!e.sent) pending.push(Object.assign({ jobId: id }, e));
  });
  pending.sort((a, b) => (Date.parse(a.at) - Date.parse(b.at)) || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));
  return { total: Math.round(total * 100) / 100, count, noPrice, pending };
}

function isDue(ledger, now, intervalMin){
  if(!ledgerTotals(ledger).pending.length) return false;
  if(intervalMin === 0 || !ledger.lastSentAt) return true;
  const last = Date.parse(ledger.lastSentAt);
  if(!isFinite(last)) return true;
  return now.getTime() - last >= intervalMin * 60000 - DUE_SLACK_MS;
}

function markSent(ledger, jobIds, nowIso){
  const x = clone(ledger);
  x.jobs = x.jobs || {};
  jobIds.forEach(id => { if(x.jobs[id]) x.jobs[id].sent = nowIso; });
  x.lastSentAt = nowIso;
  return x;
}

// jobId ของใบอนุมัติยอด 0 (kind n = เคลม) ในสมุด · กติกาเดียวกับ noPrice ของ ledgerTotals · เรียงตาม at เก่า -> ใหม่
function claimJobIds(ledger){
  const jobs = (ledger && ledger.jobs) || {};
  return Object.keys(jobs).filter(id => { const e = jobs[id]; return e && e.ar === 'approved' && !e.del && e.kind === 'n'; })
    .sort((a, b) => (Date.parse(jobs[a].at) - Date.parse(jobs[b].at)) || (a < b ? -1 : a > b ? 1 : 0));
}

function claimTail(n){ return n ? ' · ' + CLAIM + ' ' + n + ' คัน' : ''; }

// MSG-A (UX U3) · branchName ไม่มีคำว่า "สาขา" · {B} = cars.length + more
// = ข้อความ fallback ของการ์ด A (approvalFlex.buildDigestFlex) · ใบอนุมัติยอด 0 = "เคลม (ไม่มีค่าใช้จ่าย)"
function buildDigestText(o, S){
  const t = o.totals, more = o.more > 0 ? o.more : 0;
  const lines = [
    'สาขา' + o.branchName + ' · อนุมัติเพิ่ม ' + (o.cars.length + more) + ' คัน',
    'ตอนนี้ ' + fmtThaiTime(o.now.toISOString()) + ' · ยอดอนุมัติวันนี้ ' + F.fmtBaht(t.total, S) +
      ' (' + t.count + ' คัน' + claimTail(t.noPrice) + ')'
  ];
  o.cars.forEach(c => lines.push('- ' + F.fmtCar(c) + ' · ' + F.fmtModel(c) + ' · ' + approvedAmt(c, S)));
  if(more) lines.push('\u2026และอีก ' + more + ' คัน');
  if(o.all !== undefined){   // Σ ทุกสาขา (line-flex-summary 4.4) · null = อ่านไม่ได้ -> ห้ามแสดงตัวเลขที่ไม่ครบ
    lines.push(o.all ? 'รวมทุกสาขาวันนี้ ' + F.fmtBaht(o.all.total, S) + ' (' + o.all.count + ' คัน)' : 'รวมทุกสาขา: อ่านยอดไม่ได้');
  }
  return lines.join('\n');
}

// ต่อข้อความของหลายสาขาด้วย '\n\n' ให้ได้ ≤ 2 ข้อความ ≤ 5000 ตัว (S-5)
// MSG-A ≤ 1,000 ตัวต่อสาขา (U6) · 7 สาขาเต็มที่ยังอยู่ใน 2 ข้อความ · เกินนั้นตัดทิ้ง (ยอดยังเห็นในรอบถัดไป/สรุปเย็น)
function packTexts(texts){
  const out = [];
  texts.forEach(t => {
    const i = out.length - 1;
    if(i >= 0 && out[i].length + 2 + t.length <= LINE_TEXT_MAX) out[i] = out[i] + '\n\n' + t;
    else out.push(t);
  });
  return out.slice(0, MAX_MESSAGES).map(t => ({ type: 'text', text: t.slice(0, LINE_TEXT_MAX) }));
}

module.exports = { emptyLedger, applyEntry, ledgerTotals, claimJobIds, isDue, markSent, buildDigestText, packTexts };
