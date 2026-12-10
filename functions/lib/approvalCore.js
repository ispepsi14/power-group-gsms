// ตัวตัดสินว่า "การเขียนใบงานครั้งนี้มีอะไรต้องทำกับสมุดยอดอนุมัติไหม" (backend.md ข้อ 1.2 · spec 3.1 / 3.2 · AC-1..11, 18)
// pure ไม่มี I/O · เงินทุกตัวผ่าน S.jobBestPrice / S.jobHasPricedLines (ห้ามเขียนสูตรเงินที่นี่)
//
// กติกา:
//  - วันไทย = เวลา + 7 ชม. แล้วอ่าน getUTC* (ไม่พึ่ง TZ ของเครื่อง · ห้ามตัดสตริง ISO · AC-18)
//  - ดูจาก statusHistory ไม่ดู before.status -> after.status (AC-5) · ไม่ดูลายเซ็น (AC-8)
//  - approved/rejected ตัวหลังสุดของวันชนะ (กติกาเดียวกับ dailyTimeline ใน index.html)
//    เรียงตาม Date.parse(changedAt) แล้วตามลำดับในอาร์เรย์
//  - Entry ไม่มีทะเบียน / ชื่อ / เบอร์ (security ข้อ 3)
'use strict';

const TH_OFFSET_MS = 7 * 3600 * 1000;
const AMOUNT_CEILING = 1000000;               // S-13 เพดานต่อคัน
const pad2 = n => String(n).padStart(2, '0');

// 'YYYY-MM-DD' วันไทย · ค่าเสีย = ''
function thaiDayKey(v){
  let t;
  if(v instanceof Date) t = v.getTime();
  else if(typeof v === 'number') t = v;
  else if(typeof v === 'string' && v) t = Date.parse(v);
  else return '';
  if(!isFinite(t)) return '';
  const u = new Date(t + TH_OFFSET_MS);
  return u.getUTCFullYear() + '-' + pad2(u.getUTCMonth() + 1) + '-' + pad2(u.getUTCDate());
}
// '2026-12-09' -> '20261209'
function dayId(dayKey){ return String(dayKey).replace(/-/g, ''); }
// เดือนไทยของ now -> 'YYYYMM' (ธงโควตา 429)
function monthId(now){ return thaiDayKey(now).slice(0, 7).replace('-', ''); }

// ยอดของใบ + ชนิด (ใช้ร่วมกับ eveningSummary)
//  kind: p = มีบรรทัดราคา · e = ไม่มีบรรทัดราคาแต่ priceEstimate > 0 · n = ยังไม่ใส่ราคา
//  bad: ยอดไม่ finite / ติดลบ / เกินเพดาน -> amt 0 ไม่เข้ายอดรวม แสดง "ตรวจสอบยอด" (S-13)
function jobAmount(job, S){
  let raw;
  try { raw = S.jobBestPrice(job); } catch(e){ raw = NaN; }
  const bad = !(typeof raw === 'number' && isFinite(raw)) || raw < 0 || raw > AMOUNT_CEILING;
  let priced = false;
  try { priced = !!S.jobHasPricedLines(job); } catch(e){ priced = false; }
  const kind = priced ? 'p' : (Number(job.priceEstimate) > 0 ? 'e' : 'n');
  return { amt: bad ? 0 : Math.round(raw * 100) / 100, kind, bad };
}

// Entry ของใบในวัน day · null = ไม่มี approved ในวันนั้น (มีแค่ rejected ก็ null)
function approvalEntry(job, day, S){
  if(!job || typeof job !== 'object' || !day) return null;
  const hist = Array.isArray(job.statusHistory) ? job.statusHistory : [];
  const ev = [];
  hist.forEach((h, i) => {
    if(!h || (h.status !== 'approved' && h.status !== 'rejected')) return;
    if(thaiDayKey(h.changedAt) !== day) return;
    ev.push({ status: h.status, t: Date.parse(h.changedAt), i, at: String(h.changedAt) });
  });
  ev.sort((a, b) => (a.t - b.t) || (a.i - b.i));
  const firstApproved = ev.find(e => e.status === 'approved');
  if(!firstApproved) return null;
  const a = jobAmount(job, S);
  return { ar: ev[ev.length - 1].status, amt: a.amt, kind: a.kind, bad: a.bad, del: !!job.deletedAt, at: firstApproved.at };
}

function sameEntry(a, b){
  if(!a || !b) return !a && !b;
  return a.ar === b.ar && a.amt === b.amt && a.kind === b.kind && a.bad === b.bad && a.del === b.del && a.at === b.at;
}

// null = จบทันที 0 I/O (กรณีเกือบทั้งหมด) · { day, entry } = ต้องแก้สมุด (entry null = ลบออกจากสมุด)
function diffApproval(before, after, now, S){
  const day = thaiDayKey(now);
  if(!day) return null;
  const eB = approvalEntry(before, day, S), eA = approvalEntry(after, day, S);
  if(sameEntry(eA, eB)) return null;
  if(eA && eA.del && !eB) return null;        // AC-9: ลบ + อนุมัติ ทั้งที่ไม่เคยอยู่ในสมุด = ไม่มีอะไรให้ถอน
  return { day, entry: eA };
}

module.exports = { thaiDayKey, dayId, monthId, jobAmount, approvalEntry, diffApproval, sameEntry };
