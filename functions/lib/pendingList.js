// !ค้าง — รถรออนุมัติ (quoted) ทุกสาขา (spec docs/specs/line-bot-more-commands.md F3 · MB3 · MS-S3 / S5 · เจ้าของตอบข้อ 1 / 3 / 5)
//
// กติกา (ห้ามถอด):
//  - อ่านอย่างเดียว ไม่เขียนอะไรเลย · ไม่ใช้ readTotals / CARRY_STATUSES (MB3)
//  - ใบงาน: where('status','in',PENDING_STATUSES).select(EVENING_FIELDS).limit(MAX_ROWS+1) ต่อสาขา (spec ข้อ 6)
//    (กรอง deletedAt + status ซ้ำในโค้ด · เรียงเก่า -> ใหม่) · carout / rejected / approved ไม่อยู่ในรายการ
//  - แยก 2 กลุ่ม: มีราคาแล้ว (ยอด > 0) / ยังไม่เสนอราคา (ยอด 0 หรือยอดเสีย)
//  - รถ: db.getAll(...refs, { fieldMask: plate/brand/model }) เฉพาะคันที่แสดง (≤ CARS_PER_BRANCH) · ไม่อ่าน customers/
//    อ่านรถล้ม = แสดง "คิว …" / "ไม่ระบุทะเบียน" แทน ไม่ยกเลิกคำตอบ
//  - รายคันเฉพาะรับเข้าภายใน 7 วันไทย (วันนี้ + 6 วันก่อน) · เก่ากว่า/ไม่มีวันที่ = นับรวมใน "ค้างเกิน 7 วัน" (ไม่มีทะเบียน)
//  - ไม่มีชื่อ/เบอร์ลูกค้า · ค่าที่พนักงานพิมพ์ผ่าน fmtCar / fmtModel · วันที่ผ่าน thaiDayKey / fmtDateShort
'use strict';
const C = require('./approvalCore.js');
const F = require('./approvalFormat.js');
const V = require('./eveningSummary.js');
const { branchName } = require('./approvalConfig.js');

const MAX_ROWS = 2000;
const CARS_PER_BRANCH = 10;
const RECENT_DAYS = 7;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const VEHICLE_FIELDS = ['plate', 'brand', 'model'];
const PENDING_STATUSES = ['received', 'inspecting', 'quoted'];

const r2 = x => Math.round(x * 100) / 100;
const col = (db, b, c) => b === 'donmueang' ? db.collection(c) : db.collection('branches').doc(b).collection(c);
function shiftKey(k, days){
  const p = String(k).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}

async function readVehicles(db, b, cars){
  const out = cars.map(c => ({ plate: '', brand: '', model: '', queueNo: c.queueNo, jobNumber: c.jobNumber,
    inDay: c.inDay, amt: c.amt, kind: c.kind, bad: c.bad }));
  const idx = [];
  cars.forEach((c, i) => { if(typeof c.vehicleId === 'string' && DOC_ID_RE.test(c.vehicleId)) idx.push(i); });
  if(!idx.length) return out;
  try {
    const vs = await db.getAll(...idx.map(i => col(db, b, 'vehicles').doc(cars[i].vehicleId)), { fieldMask: VEHICLE_FIELDS });
    vs.forEach((s, k) => {
      const v = (s && s.exists && s.data()) || {};
      Object.assign(out[idx[k]], { plate: v.plate || '', brand: v.brand || '', model: v.model || '' });
    });
  } catch(e){ /* ทะเบียนไม่ขึ้น แต่ยอดยังถูก */ }
  return out;
}

// ผลรวมของแถวที่แสดง (ยอดเสีย = ไม่นับเงิน) · ใช้ทั้งการ์ดและ text
const hasPrice = c => !c.bad && (Number(c.amt) || 0) > 0;
const splitCars = cars => ({ priced: cars.filter(hasPrice), notQuoted: cars.filter(c => !hasPrice(c)) });
const shownTotal = cars => r2(cars.reduce((t, c) => t + (c.bad ? 0 : (Number(c.amt) || 0)), 0));

// -> { now, today, sections: [{ b, branchName, count, total, cars, more, old, truncated }], rows, truncated }
async function readPending(db, branches, n, S){
  const today = C.thaiDayKey(n), from = shiftKey(today, -(RECENT_DAYS - 1));
  let rows = 0;
  const sections = await Promise.all(branches.map(async b => {
    const q = await col(db, b, 'jobs').where('status', 'in', PENDING_STATUSES).select(...V.EVENING_FIELDS).limit(MAX_ROWS + 1).get();
    let docs = q.docs || [];
    const truncated = docs.length > MAX_ROWS;
    if(truncated) docs = docs.slice(0, MAX_ROWS);
    rows += docs.length;
    const quoted = { count: 0, total: 0, cars: [] };
    docs.forEach(d => {
      const r = d.data();
      if(!r || r.deletedAt || PENDING_STATUSES.indexOf(r.status) < 0) return;
      const a = C.jobAmount(r, S);
      quoted.count++; if(!a.bad) quoted.total += a.amt;
      quoted.cars.push({ vehicleId: r.vehicleId || '', queueNo: r.queueNo || '', jobNumber: r.jobNumber || '',
        inDay: C.thaiDayKey(r.createdAt), amt: a.amt, kind: a.kind, bad: a.bad, _t: Date.parse(r.createdAt) || 0 });
    });
    quoted.total = r2(quoted.total);
    quoted.cars.sort((x, y) => x._t - y._t);
    const recent = quoted.cars.filter(c => c.inDay && c.inDay >= from && c.inDay <= today);
    const cars = await readVehicles(db, b, recent.slice(0, CARS_PER_BRANCH));
    return { b, branchName: branchName(b), count: quoted.count, total: quoted.total, cars,
      more: recent.length - cars.length, old: quoted.count - recent.length, truncated };
  }));
  return { now: n, today, sections, rows, truncated: sections.some(s => s.truncated) };
}

function pendingSum(r){
  let count = 0, total = 0, old = 0;
  r.sections.forEach(s => { count += s.count; total += s.total; old += s.old; });
  return { count, total: r2(total), old };
}
const pendingAlt = r => 'รถรออนุมัติ ' + pendingSum(r).count + ' คัน · ' + r.sections.length + ' สาขา';
const sinceText = (inDay, today) => inDay === today ? 'วันนี้' : 'ค้างจาก ' + F.fmtDateShort(inDay, today);

function pendingText(r, S){
  const a = pendingSum(r);
  const L = ['รถรออนุมัติ ' + F.fmtDateLong(r.today) + ' · ยอดเสนอรวม ' + F.fmtBaht(a.total, S) + ' (' + a.count + ' คัน)'];
  r.sections.forEach(s => {
    L.push('', 'สาขา' + s.branchName + ' ' + s.count + ' คัน · ' + F.fmtBaht(s.total, S));
    if(!s.count){ L.push('ไม่มีรถรออนุมัติ'); return; }
    const g = splitCars(s.cars);
    if(g.priced.length){ L.push('มีราคาแล้ว รอลูกค้าตอบ');
      g.priced.forEach(c => L.push('- ' + F.fmtCar(c) + ' · ' + F.fmtModel(c) + ' | ' + F.fmtAmt(c, S) + ' (' + sinceText(c.inDay, r.today) + ')')); }
    if(g.notQuoted.length){ L.push('ยังไม่เสนอราคา');
      g.notQuoted.forEach(c => L.push('- ' + F.fmtCar(c) + ' · ' + F.fmtModel(c) + ' (' + sinceText(c.inDay, r.today) + ')')); }
    if(s.more > 0) L.push('\u2026และอีก ' + s.more + ' คัน');
    if(s.cars.length) L.push('ยอดรวม ' + s.cars.length + ' คัน ' + F.fmtBaht(shownTotal(s.cars), S));
    if(s.old) L.push('ค้างเกิน 7 วัน ' + s.old + ' คัน');
  });
  if(r.truncated) L.push('', 'ข้อมูลเกินเพดาน ตัวเลขอาจไม่ครบ');
  return L.join('\n');
}

module.exports = { MAX_ROWS, CARS_PER_BRANCH, VEHICLE_FIELDS, PENDING_STATUSES, readPending, splitCars, shownTotal, pendingSum, pendingAlt, sinceText, pendingText };
