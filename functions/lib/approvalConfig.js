// ค่าตั้งของบอทสรุปยอดอนุมัติ (spec docs/specs/line-approval-total-bot.md ข้อ 12 · backend.md ข้อ 1.1 / 3 · security ข้อ 7)
// อ่านจาก functions/approvalbot.config.json (ไฟล์ที่ commit · ไม่มี groupId / token) · pure ไม่ require firebase-*
//
// กติกา (ห้ามถอด):
//  - fail-closed: ไฟล์ไม่มี / JSON เสีย / array / "true" / 1 -> enabled:false (S-17) · ห้าม throw ทุกกรณี
//  - เปิดได้เฉพาะ approvalBotEnabled === true (literal) และมีสาขาที่ผ่านอย่างน้อย 1 สาขา (S-18)
//  - สาขา: /^[a-z0-9]{1,40}$/ และต้องอยู่ใน BRANCH_NAMES · ซ้ำ = ตัด · ลำดับตามไฟล์ (ลำดับในสรุปเย็น)
//  - intervalMin จำนวนเต็ม 0..240 (0 = เด้งทุกคัน) ผิด = 30 · dailyPushCap จำนวนเต็ม 1..200 ผิด = 60
//  - (line-bot-more-commands) morningPushEnabled === true (literal) เท่านั้นจึงเปิดสรุปเช้า 08:30 · อื่น = false
//    staleDays จำนวนเต็ม 1..30 ผิด/ไม่มี = 3 · สองคีย์นี้อยู่ในผลทุกกรณี (รวมไฟล์เสีย / ปิดบอท)
'use strict';

// ต้องตรงกับ BRANCH_ROOT_ENTRY + BRANCH_DIRECTORY ใน public/index.html (tests/line-approval-bot.guard.js K3 / T-NAMES)
const BRANCH_NAMES = {
  donmueang: 'ดอนเมือง', wongwianyai: 'วงเวียนใหญ่', prachauthit72: 'ประชาอุทิศ 72',
  samutprakan: 'พัทยา', samutsakhon: 'สมุทรสาคร', ayutthaya: 'อยุธยา', chiangmai: 'เชียงใหม่'
};
const BRANCH_ID_RE = /^[a-z0-9]{1,40}$/;
const DEFAULT_INTERVAL_MIN = 30;
const DEFAULT_DAILY_PUSH_CAP = 60;
const DEFAULT_STALE_DAYS = 3;

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// reason: 'ok' | 'missing' | 'bad-json' | 'not-object' | 'off' | 'no-branches' (ให้เทสต์ดู · ไม่ log)
function parseApprovalConfig(text){
  const off = (reason, extra) => Object.assign({ enabled: false, branches: [], intervalMin: DEFAULT_INTERVAL_MIN,
    dailyPushCap: DEFAULT_DAILY_PUSH_CAP, reason, morningPushEnabled: false, staleDays: DEFAULT_STALE_DAYS }, extra || {});
  if(text === undefined || text === null) return off('missing');
  let j;
  try { j = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch(e){ return off('bad-json'); }
  if(!j || typeof j !== 'object' || Array.isArray(j)) return off('not-object');

  const iv = j.intervalMin, cap = j.dailyPushCap;
  const intervalMin = Number.isInteger(iv) && iv >= 0 && iv <= 240 ? iv : DEFAULT_INTERVAL_MIN;
  const dailyPushCap = Number.isInteger(cap) && cap >= 1 && cap <= 200 ? cap : DEFAULT_DAILY_PUSH_CAP;
  const sd = j.staleDays;
  const staleDays = Number.isInteger(sd) && sd >= 1 && sd <= 30 ? sd : DEFAULT_STALE_DAYS;
  const morningPushEnabled = j.morningPushEnabled === true;
  const branches = [];
  if(Array.isArray(j.branches)){
    j.branches.forEach(b => {
      if(typeof b === 'string' && BRANCH_ID_RE.test(b) && own(BRANCH_NAMES, b) && branches.indexOf(b) < 0) branches.push(b);
    });
  }
  if(j.approvalBotEnabled !== true) return off('off', { branches, intervalMin, dailyPushCap, morningPushEnabled, staleDays });
  if(!branches.length) return off('no-branches', { intervalMin, dailyPushCap, morningPushEnabled, staleDays });
  return { enabled: true, branches, intervalMin, dailyPushCap, reason: 'ok', morningPushEnabled, staleDays };
}

// ชื่อสาขาไม่มีคำว่า "สาขา" (ตัวประกอบข้อความเติมเอง) · ไม่รู้จัก = คืน id
function branchName(id){
  return own(BRANCH_NAMES, id) ? BRANCH_NAMES[id] : String(id);
}

module.exports = { BRANCH_NAMES, parseApprovalConfig, branchName };
