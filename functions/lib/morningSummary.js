// สรุปเช้า 08:30 + รถค้างเกิน N วัน ใน push เดียว (spec docs/specs/line-bot-more-commands.md F4 + F2 · MB4 · MU4 · เจ้าของตอบข้อ 2 / 3)
// ตัวอ่าน + คัดแยกต่อสาขา · การส่ง/ด่านโควตาอยู่ใน approvalBot.morning() (MB6)
//
// กติกา (ห้ามถอด):
//  - อ่านอย่างเดียว · query ไม่มี composite index (MB4):
//      นัด   = where appointmentDate ∈ [วันนี้−30, วันนี้] (range ฟิลด์เดียว) แล้วกรอง status/deletedAt ในหน่วยความจำ
//      ค้าง  = where status in CARRY (≤ 30 ค่า) .limit(MAX_ROWS+1) แล้วกรอง createdAt ในหน่วยความจำ
//  - นัดวันนี้/นัดเลยกำหนด = status ∈ {scheduled, carout} (นัดที่ยังค้างนับเป็น "นัด" ตาม MS1)
//    · carout ไม่นับเป็นงานค้าง/รถค้าง (เจ้าของตอบข้อ 3) · ready / received ไม่อยู่ในรายการรถค้าง
//  - รถค้าง = repairing/aligning ที่ค้าง ≥ staleDays+1 วัน นับจาก changedAt ตัวหลังสุดของสถานะปัจจุบัน
//    ไม่มี = createdAt + ธง unknown ("ไม่ทราบวันเข้า") · วันเสียทั้งคู่ = ข้าม
//  - select ไม่มีชื่อ/เบอร์/customerId
'use strict';
const C = require('./approvalCore.js');
const F = require('./approvalFormat.js');
const V = require('./eveningSummary.js');
const { branchName } = require('./approvalConfig.js');

const MAX_ROWS = 2000;
const APPT_LOOKBACK_DAYS = 30;
const NOT_QUOTED_DAYS = 7;
const CARRY = ['received', 'inspecting', 'quoted', 'approved', 'repairing', 'aligning', 'ready'];
const APPT_STATUSES = ['scheduled', 'carout'];
const APPT_FIELDS = ['status', 'deletedAt', 'appointmentDate', 'createdAt', 'vehicleId', 'queueNo', 'jobNumber'];
const STALE_STATUS_TH = { repairing: 'กำลังซ่อม', aligning: 'รอตั้งศูนย์' };
// ลำดับแถวย่อยใต้ "งานค้างจากเมื่อวาน" (MU4) · nq = received/inspecting ภายใน 7 วัน
const CARRY_ROWS = [['nq', 'ยังไม่เสนอราคา'], ['quoted', 'รอลูกค้าตัดสินใจ'], ['approved', 'อนุมัติรอซ่อม'],
  ['repairing', 'กำลังซ่อม'], ['aligning', 'รอตั้งศูนย์'], ['ready', 'พร้อมส่ง']];
const DAY_MS = 86400000;

function shiftKey(k, days){
  const p = String(k).split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

// วันไทยที่เข้าสถานะปัจจุบัน (changedAt ตัวหลังสุดที่อ่านได้) · '' = ไม่ทราบ
function statusSince(job){
  let k = '';
  (Array.isArray(job.statusHistory) ? job.statusHistory : []).forEach(h => {
    if(h && h.status === job.status){ const x = C.thaiDayKey(h.changedAt); if(x) k = x; }
  });
  return k;
}

// pure: แยกผล query ของสาขาเดียว
function classify(apptRows, carryRows, today, staleDays){
  const appts = [], stale = [];
  const z = { overdue: 0, carry: 0, nq: 0, quoted: 0, approved: 0, repairing: 0, aligning: 0, ready: 0 };
  const nqFrom = shiftKey(today, -(NOT_QUOTED_DAYS - 1));
  (apptRows || []).forEach(j => {
    if(!j || j.deletedAt || APPT_STATUSES.indexOf(j.status) < 0) return;
    const ad = typeof j.appointmentDate === 'string' && DAY_KEY_RE.test(j.appointmentDate) ? j.appointmentDate : '';
    if(ad === today) appts.push(j);
    else if(ad && ad < today) z.overdue++;
  });
  (carryRows || []).forEach(j => {
    if(!j || j.deletedAt || CARRY.indexOf(j.status) < 0) return;
    const inDay = C.thaiDayKey(j.createdAt);
    if(inDay && inDay < today){
      if(j.status === 'received' || j.status === 'inspecting'){
        if(inDay >= nqFrom){ z.nq++; z.carry++; }
      } else { z[j.status]++; z.carry++; }
    }
    if(!STALE_STATUS_TH[j.status]) return;
    let since = statusSince(j), unknown = false;
    if(!since){ since = inDay; unknown = true; }
    if(!since || since > today) return;
    const days = daysBetween(since, today);
    if(days >= staleDays + 1) stale.push({ vehicleId: j.vehicleId || '', queueNo: j.queueNo || '', jobNumber: j.jobNumber || '',
      status: j.status, days, unknown });
  });
  appts.sort((a, b) => String(a.queueNo || '').localeCompare(String(b.queueNo || ''), 'en', { numeric: true }));
  stale.sort((a, b) => b.days - a.days);
  return { appts, z, stale };
}

// dbq = ตัวห่อ timeout ของผู้เรียก · colFn(b, 'jobs') = collection ของสาขา
async function readMorningBranch(dbq, colFn, b, today, staleDays){
  const [ap, cq] = await Promise.all([
    dbq(colFn(b, 'jobs').where('appointmentDate', '>=', shiftKey(today, -APPT_LOOKBACK_DAYS)).where('appointmentDate', '<=', today)
      .select(...APPT_FIELDS).limit(MAX_ROWS + 1).get()),
    dbq(colFn(b, 'jobs').where('status', 'in', CARRY).select(...V.EVENING_FIELDS).limit(MAX_ROWS + 1).get())]);
  const rows = q => (q.docs || []).slice(0, MAX_ROWS).map(d => Object.assign({ id: d.id }, d.data()));
  const truncated = (ap.docs || []).length > MAX_ROWS || (cq.docs || []).length > MAX_ROWS;
  return Object.assign({ b, branchName: branchName(b), truncated }, classify(rows(ap), rows(cq), today, staleDays));
}

const hasData = s => s.appts.length > 0 || s.z.overdue > 0 || s.z.carry > 0 || s.stale.length > 0;
function morningSum(o){
  const a = { appts: 0, overdue: 0, carry: 0, nq: 0, stale: 0 };
  o.sections.forEach(s => { a.appts += s.appts.length; a.overdue += s.z.overdue; a.carry += s.z.carry; a.nq += s.z.nq; a.stale += s.stale.length; });
  return a;
}
const staleLabel = o => 'ค้างเกิน ' + o.staleDays + ' วัน';
function morningAlt(o){
  const a = morningSum(o);
  return 'สรุปเช้า ' + F.fmtDateLong(o.today) + ' · นัดวันนี้ ' + a.appts + ' คัน · งานค้าง ' + a.carry + ' คัน' +
    (a.stale ? ' · ' + staleLabel(o) + ' ' + a.stale + ' คัน' : '');
}
// o = { now, today, staleDays, sections: [{ ..., apptCars, staleCars }] }
function morningText(o){
  const L = ['สรุปเช้า ' + F.fmtDateLong(o.today)];
  o.sections.forEach(s => {
    const cars = s.apptCars || [], more = s.appts.length - cars.length;
    L.push('', 'สาขา' + s.branchName, 'นัดวันนี้ ' + s.appts.length + ' คัน' +
      (cars.length ? ': ' + cars.map(F.fmtCar).join(' · ') : '') + (cars.length && more > 0 ? ' \u2026และอีก ' + more + ' คัน' : ''));
    if(s.z.overdue) L.push('นัดเลยกำหนด (ยังไม่มา) ' + s.z.overdue + ' คัน');
    L.push('งานค้างจากเมื่อวาน ' + s.z.carry + ' คัน');
    CARRY_ROWS.forEach(([k, label]) => { if(s.z[k]) L.push('  ' + label + ' ' + s.z[k] + ' คัน'); });
    if(s.stale.length){
      L.push(staleLabel(o) + ' ' + s.stale.length + ' คัน');
      (s.staleCars || []).forEach((c, i) => { const st = s.stale[i];
        L.push('- ' + F.fmtCar(c) + ' · ' + F.fmtModel(c) + ' | ' + STALE_STATUS_TH[st.status] + ' ' + st.days + ' วัน' + (st.unknown ? ' (ไม่ทราบวันเข้า)' : '')); });
    }
  });
  return L.join('\n');
}

module.exports = { CARRY, APPT_FIELDS, STALE_STATUS_TH, CARRY_ROWS, classify, readMorningBranch, hasData, morningSum, morningAlt, morningText };
