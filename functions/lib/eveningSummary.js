// สรุปเย็น 18:30 (MSG-B) — คัดรถค้างจากผล query + ประกอบข้อความ (backend.md ข้อ 1.4 / 6 · UX U4 / U6 · AC-20..23) · pure
//
//  - ยกไปพรุ่งนี้ = รถ quoted · ยังไม่เสนอราคา = received + inspecting (นับคันอย่างเดียว) · ที่เหลือไม่นับ
//  - "ค้างจากวันไหน" = วันไทยของ createdAt (PM ตัดสิน Q-1) · quotedSince() เตรียมไว้ถ้าจะสลับ
//  - deletedAt กรองในหน่วยความจำ (query == ให้ตรงทั้งไม่มีฟิลด์กับ null ไม่ได้)
//  - ทั้งข้อความ ≤ 4,500 ตัว: ลดรายการรถต่อสาขา 5 -> 3 -> 0 (ห้ามตัดกลางบรรทัด)
'use strict';
const F = require('./approvalFormat.js');
const { thaiDayKey, jobAmount } = require('./approvalCore.js');
const { fmtThaiTime } = require('./dates.js');

// ฟิลด์ที่ query เย็นอ่าน (.select) — ไม่มี signatures / customer* / phone / notes / photos (S-22)
const EVENING_FIELDS = ['status', 'deletedAt', 'createdAt', 'statusHistory', 'partsNeeded', 'discountType', 'discountValue',
  'priceEstimate', 'vehicleId', 'jobNumber', 'queueNo'];
const EVENING_MAX_CHARS = 4500;
const LIST_STEPS = [5, 3, 0];

function shiftKey(k, days){
  const p = String(k).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}

// rows: [{ id, ...ข้อมูลใบงาน }] · today: 'YYYY-MM-DD'
function carryOver(rows, today, S){
  const yesterday = shiftKey(today, -1);
  const z = () => ({ count: 0, total: 0 });
  const q = { count: 0, total: 0, noPrice: 0, byDay: { today: z(), yesterday: z(), older: z() }, cars: [] };
  let notQuoted = 0;
  (rows || []).forEach(r => {
    if(!r || r.deletedAt) return;
    if(r.status === 'received' || r.status === 'inspecting'){ notQuoted++; return; }
    if(r.status !== 'quoted') return;
    const a = jobAmount(r, S), inDay = thaiDayKey(r.createdAt);
    q.count++;
    if(!a.bad) q.total += a.amt;
    if(a.kind === 'n') q.noPrice++;
    const bucket = inDay === today ? 'today' : inDay === yesterday ? 'yesterday' : 'older';
    q.byDay[bucket].count++;
    if(!a.bad) q.byDay[bucket].total += a.amt;
    q.cars.push({ jobId: r.id, vehicleId: r.vehicleId || '', queueNo: r.queueNo || '', jobNumber: r.jobNumber || '',
      inDay, amt: a.amt, kind: a.kind, bad: a.bad, _t: Date.parse(r.createdAt) || 0 });
  });
  const r2 = x => Math.round(x * 100) / 100;
  q.total = r2(q.total);
  Object.keys(q.byDay).forEach(k => { q.byDay[k].total = r2(q.byDay[k].total); });
  q.cars.sort((a, b) => a._t - b._t);          // เก่าสุดก่อน (ค้างนานสุดสำคัญสุด)
  q.cars.forEach(c => { delete c._t; });
  return { quoted: q, notQuoted: { count: notQuoted } };
}

// วันไทยของ 'quoted' ตัวหลังสุดใน statusHistory (ทางเลือกของ Q-1 · ยังไม่ใช้)
function quotedSince(job){
  let k = '';
  ((job && job.statusHistory) || []).forEach(h => { if(h && h.status === 'quoted') k = thaiDayKey(h.changedAt); });
  return k;
}

function noPriceTail(n){ return n ? ' · ยังไม่ใส่ราคา ' + n + ' คัน' : ''; }

// MSG-B-S / MSG-B0 ของสาขาเดียว · listMax = จำนวนบรรทัดรถสูงสุด
function branchSection(s, today, listMax, S){
  const a = s.approved, q = s.carry.quoted, R = s.carry.notQuoted.count;
  if(!a.count && !q.count && !R) return 'สาขา' + s.branchName + '\nวันนี้ไม่มีอนุมัติ · ไม่มีรถค้างอนุมัติ';
  const L = ['สาขา' + s.branchName,
    'อนุมัติวันนี้ ' + F.fmtBaht(a.total, S) + ' (' + a.count + ' คัน' + noPriceTail(a.noPrice) + ')'];
  if(!q.count){
    L.push('ยกไปพรุ่งนี้: ไม่มีรถค้างอนุมัติ');
  } else {
    L.push('ยกไปพรุ่งนี้ ' + F.fmtBaht(q.total, S) + ' (' + q.count + ' คัน' + noPriceTail(q.noPrice) + ')');
    L.push([['today', 'เข้าวันนี้'], ['yesterday', 'เข้าเมื่อวาน'], ['older', 'เก่ากว่านั้น']]
      .filter(x => q.byDay[x[0]].count)
      .map(x => x[1] + ' ' + q.byDay[x[0]].count + ' คัน ' + F.fmtBaht(q.byDay[x[0]].total, S)).join(' · '));
    const shown = (s.cars || []).slice(0, listMax);
    shown.forEach(c => L.push('- ' + F.fmtCar(c) + ' · ' + F.fmtModel(c) + ' · ' + F.fmtAmt(c, S) +
      (c.inDay && c.inDay < today ? ' (ค้างจาก ' + F.fmtDateShort(c.inDay, today) + ')' : '')));
    if(q.count > shown.length) L.push('\u2026และอีก ' + (q.count - shown.length) + ' คัน');
  }
  if(R) L.push('ยังไม่เสนอราคา ' + R + ' คัน');
  return L.join('\n');
}

// MSG-B ทั้งข้อความ · sections เรียงตามรายชื่อสาขาในค่าตั้ง
function buildEveningText(o, S){
  const today = thaiDayKey(o.now);
  const head = 'สรุปเย็น ' + F.fmtDateLong(today) + ' · ' + fmtThaiTime(o.now.toISOString());
  let text = '';
  for(const k of LIST_STEPS){
    text = [head].concat(o.sections.map(s => branchSection(s, today, k, S))).join('\n\n');
    if(text.length <= EVENING_MAX_CHARS) break;
  }
  return text;
}

module.exports = { EVENING_FIELDS, carryOver, quotedSince, buildEveningText };
