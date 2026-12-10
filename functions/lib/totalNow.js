// คำสั่ง !ยอด ในกลุ่ม LINE — ยอดอนุมัติ ณ ตอนนี้ แยกสาขา + รวม (spec docs/specs/line-total-command.md · UX U2/U3 · TB4/TB5)
// readTotals() อ่านอย่างเดียว · buildTotalText() pure
//
// กติกา (ห้ามถอด):
//  - ใช้ตัวคิดเงินเดิมเท่านั้น: สมุด = D.ledgerTotals · รถค้าง = V.carryOver · เงิน = F.fmtBaht (ห้ามเขียนสูตรเงินใหม่)
//  - อ่านสมุดด้วย get ธรรมดา — ห้าม runTransaction / markSent / เขียน lineBotState (MSG-A ยังต้องส่งใบเดิมได้ · LT15)
//  - ห้ามเรียก createApprovalBot / evening() / sendDigest() (TB4)
//  - query รถค้าง .limit(MAX_ROWS + 1) ในตัว query (ไม่ใช่ slice ทีหลัง) แล้วตัดที่ MAX_ROWS (TB4)
//  - ข้อความมีแค่ชื่อสาขา (จากค่าตั้ง) + ตัวเลข · ห้ามต่อค่าจากใบงาน (ทะเบียน / รุ่น / ชื่อ / เลขงาน) เข้าข้อความ (U6)
//  - buildTotalText() = ข้อความ fallback ของการ์ด !ยอด (approvalFlex.buildTotalFlex · line-flex-summary) · แถวศูนย์ไม่แสดง
//    ใบอนุมัติยอด 0 = "เคลม (ไม่มีค่าใช้จ่าย)" · ยังไม่เสนอราคา = ช่วง 7 วันจาก carryOver · ไม่มีแถวเตือนใบค้าง
'use strict';
const C = require('./approvalCore.js');
const D = require('./approvalDigest.js');
const V = require('./eveningSummary.js');
const F = require('./approvalFormat.js');
const { branchName } = require('./approvalConfig.js');
const { fmtThaiTime } = require('./dates.js');
const { CLAIM, notQuotedShort, sumNotQuoted } = require('./approvalFlex.js');

const CARRY_STATUSES = ['quoted', 'received', 'inspecting'];   // = CARRY_STATUSES ของ approvalBot.evening()
const MAX_ROWS = 2000;                                          // = EVENING_MAX_ROWS ของ approvalBot.evening()

// path เดียวกับ approvalBot: ดอนเมือง = jobs/ ที่ราก · สาขาอื่น = branches/{b}/jobs
function jobsCol(db, b){ return b === 'donmueang' ? db.collection('jobs') : db.collection('branches').doc(b).collection('jobs'); }
function ledgerDocId(b, dayKey){ return 'apprDay_' + b + '_' + C.dayId(dayKey); }

// -> Promise<{ sections: [{ b, approved, carry, rows, truncated }], rows, truncated }>
// ทุกการอ่านเป็น Promise.all ก้อนเดียว (ผู้เรียกห่อ timeout ทั้งก้อน · TB3)
function readTotals(db, branches, dayKey, S){
  const ledgers = branches.map(b => db.collection('lineBotState').doc(ledgerDocId(b, dayKey)).get());
  const queries = branches.map(b => jobsCol(db, b).where('status', 'in', CARRY_STATUSES).select(...V.EVENING_FIELDS)
    .limit(MAX_ROWS + 1).get());
  return Promise.all(ledgers.concat(queries)).then(res => {
    let rows = 0, truncated = false;
    const sections = branches.map((b, i) => {
      const snap = res[i], q = res[branches.length + i];
      const approved = D.ledgerTotals(snap && snap.exists ? snap.data() : D.emptyLedger(b, dayKey));
      let docs = (q && q.docs) || [];
      const cut = docs.length > MAX_ROWS;
      if(cut){ docs = docs.slice(0, MAX_ROWS); truncated = true; }
      rows += docs.length;
      const carry = V.carryOver(docs.map(d => Object.assign({ id: d.id }, d.data())), dayKey, S);
      return { b, approved, carry, rows: docs.length, truncated: cut };
    });
    return { sections, rows, truncated };
  });
}

function noPriceTail(n){ return n ? ' · ยังไม่ใส่ราคา ' + n + ' คัน' : ''; }   // รถ quoted (ยังไม่อนุมัติ) เท่านั้น
function claimTail(n){ return n ? ' · ' + CLAIM + ' ' + n + ' คัน' : ''; }            // ใบอนุมัติยอด 0

// บรรทัด 2–4 ของ U2 (ใช้ทั้งสาขาและส่วนรวม)
function bodyLines(a, q, R, S){
  const L = ['อนุมัติแล้ว ' + F.fmtBaht(a.total, S) + ' (' + a.count + ' คัน' + claimTail(a.noPrice) + ')'];
  if(q.count) L.push('ยังไม่อนุมัติ ' + F.fmtBaht(q.total, S) + ' (' + q.count + ' คัน' + noPriceTail(q.noPrice) + ')');
  if(R.count) L.push('ยังไม่เสนอราคา ' + notQuotedShort(R));
  return L;
}

// o = { now: Date, sections: [{ b, approved, carry }], truncated }
function buildTotalText(o, S){
  const today = C.thaiDayKey(o.now);
  const r2 = x => Math.round(x * 100) / 100;
  const sum = { a: { total: 0, count: 0, noPrice: 0 }, q: { total: 0, count: 0, noPrice: 0 }, R: null };
  const parts = ['ยอด ณ ตอนนี้ ' + F.fmtDateLong(today) + ' · ' + fmtThaiTime(o.now.toISOString())];
  o.sections.forEach(s => {
    const a = s.approved, q = s.carry.quoted, R = s.carry.notQuoted;
    sum.a.total += a.total; sum.a.count += a.count; sum.a.noPrice += a.noPrice;
    sum.q.total += q.total; sum.q.count += q.count; sum.q.noPrice += q.noPrice;
    const head = 'สาขา' + branchName(s.b);
    parts.push(!a.count && !q.count && !R.count ? head + '\nไม่มีรายการวันนี้'
                                          : [head].concat(bodyLines(a, q, R, S)).join('\n'));
  });
  sum.R = sumNotQuoted(o.sections.map(s => s.carry.notQuoted));
  sum.a.total = r2(sum.a.total); sum.q.total = r2(sum.q.total);
  parts.push(['รวม ' + o.sections.length + ' สาขา'].concat(bodyLines(sum.a, sum.q, sum.R, S)).join('\n'));
  if(o.truncated) parts.push('※ รถค้างเกิน 2,000 คัน ตัวเลขอาจไม่ครบ');
  return parts.join('\n\n');
}

module.exports = { CARRY_STATUSES, MAX_ROWS, readTotals, buildTotalText };
