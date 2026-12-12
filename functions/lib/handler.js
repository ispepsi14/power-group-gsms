// ตัว webhook ของ LINE Bot (spec docs/specs/line-bot-queue-command.md ส่วน B / C · UX U2/U3)
// createHandler(deps) -> async (req, res)  — index.js แค่ห่อด้วย onRequest
//
// กติกาที่ไฟล์นี้ต้องรักษา (ห้ามถอด):
//  - ตรวจลายเซ็นจาก req.rawBody ก่อนแตะ Firestore / LINE (S1 · C22)
//  - ตอบข้อมูลลูกค้าเฉพาะ source.type === 'group' ที่ lineGroups/{id} ได้รับอนุมัติแล้ว (S4)
//  - Admin SDK อ่านอย่างเดียว เขียนได้แค่ lineGroups (create ตอน join / lastSeenAt / memberCount + memberChangedAt
//    ตอน memberJoined/memberLeft ของกลุ่มที่มีเอกสารแล้วเท่านั้น) และ lineBotState (create กันซ้ำ /
//    delete คืน claim ของ event ตัวเองเมื่อ join ล้มชั่วคราว — bugfix-round2 M5-a / M5-d)
//    ห้ามเขียนใบงาน: flushState ของเครื่องในร้านใช้ set ทั้งเอกสาร ฟิลด์ที่ function เติมจะหายอยู่ดี (BR-7)
//  - ไม่มีเส้นไหนเปลี่ยนสถานะกลุ่มเป็นอนุมัติ — มีแต่แอดมินในแอป (S3)
//  - ใช้ reply เท่านั้น ไม่มีการส่งแบบ push / multicast / broadcast
//  - log: groupId / คำสั่ง / จำนวน / ผลแต่ละช่อง / เวลา เท่านั้น ห้ามชื่อ เบอร์ ทะเบียน URL replyToken userId
//    ข้อความที่ไม่ใช่คำสั่ง และ err.message ดิบ (S9 · C27)
//  - reply ให้เสร็จก่อนตอบ HTTP 200 (2nd gen ตัด CPU หลังตอบ · ข้อ 6.6)
//  - (24 ต.ค. 2569 bugfix-sweep G4-NET-H1/H2) events ใน POST เดียวประมวลผลขนาน ใต้ deadline รวม
//    EVENTS_DEADLINE_MS · ทุกการเรียก Firestore มี timeout DB_TIMEOUT_MS -> ข้อความ dbDown (ไม่เงียบ)
//    · งบภาพ IMAGE_BUDGET_MS · timeoutSeconds ใน index.js ต้องเผื่อเกิน deadline นี้เสมอ
//  - (26 ต.ค. 2569 bugfix-round2 M5-a) memberJoined / memberLeft: get ก่อน ไม่มีเอกสาร = เลิก (ไม่สร้าง)
//    · นับสมาชิก timeout MEMBER_COUNT_TIMEOUT_MS · นับไม่ได้ก็ยังเขียน memberChangedAt · ไม่ claim ไม่ reply
//    · ห้ามแตะ/ log ev.joined.members / ev.left.members (userId) · ไม่เปลี่ยน status (ไม่พักสิทธิ์)
//  - (M5-d) join ล้มชั่วคราว -> reply T.joinFailed + ลบ claim (best effort CLAIM_RELEASE_MS) ให้ redelivery
//    ทำใหม่ได้ · ก่อนสรุปว่า create ล้ม ต้อง get ซ้ำ (เขียนสำเร็จแต่คำตอบหาย = ตอบรหัสตามปกติ)
//  - (10 ธ.ค. 2569 line-total-command) "!ยอด" / "！ยอด" = ยอดอนุมัติ ณ ตอนนี้ ทุกสาขา (ตรรกะเงินใน lib/totalNow.js)
//    เปิดเฉพาะ deps.totalCommandEnabled === true (สวิตช์ปิด = เงียบ 0 I/O 0 log) · ทุกกลุ่มที่ approved ใช้ได้ (เจ้าของตัดสิน)
//    บอทสรุปยอดปิด (deps.approvalConfig) -> T.totalOff ไม่มีตัวเลข · cooldown 30 วิ/กลุ่ม ตั้งก่อน await ของการอ่านยอด
//    อ่านอย่างเดียว ไม่มี transaction · timeout = min(dbTimeoutMs, เวลาที่เหลือ − REPLY_RESERVE_MS) · เหลือ < 1 วิ = dbDown
//    log: step 'total' { result, gid4, n, rows, ms, code, fmt, why } เท่านั้น · ห้าม gid เต็ม / ยอดเงิน / ข้อความที่ตอบ
//    ตอบเป็นการ์ด Flex (approvalFlex.buildTotalFlex) ที่ผ่าน validateFlexMessage · ไม่ผ่าน = text เดิม (line-flex-summary)
//  - (10 ธ.ค. 2569 line-bot-more-commands) "!ยอดเดือน" (lib/monthTotal.js) / "!ค้าง" (lib/pendingList.js) · reply เท่านั้น
//    สวิตช์ deps.monthCommandEnabled / deps.pendingCommandEnabled === true เป๊ะ · เช็กก่อนจับคำสั่ง (ปิด = เงียบ 0 I/O 0 log)
//    ลำดับเดียวกับ !ยอด · cooldown แยก Map (60 / 30 วิ) ตั้งแบบ synchronous ก่อน await ของการอ่าน · ไม่แตะธง apprQuota_*
//    log: step 'month' / 'pending' { result, gid4, n, rows, ms, code, fmt, why } เท่านั้น
//  - (12 ธ.ค. 2569 line-bot-branch-lookup · spec docs/specs/line-bot-branch-lookup.md)
//    สาขาของกลุ่ม lineGroups.branch: ไม่มีฟิลด์ = donmueang (ข้อความเหมือน 6.3.0 ทุกตัวอักษร · B1) · donmueang/wongwianyai/samutsakhon/all
//    ค่าอื่น = T.denied + log 'bad-branch' ไม่อ่าน jobs (fail-closed · A6) · ตัวย่อ !ด4 !ว4 !ส4 ชนะสาขาของกลุ่มเสมอ
//    ดอนเมือง = path ราก · สาขาอื่น = branches/{b}/… (jobs, vehicles, customers, jobPhotos, Storage jobPrints/jobPhotos)
//    safePhotoPath ยอมเฉพาะ prefix ของสาขาเดียวกับใบงาน (S7/S8) · ลิงก์ภาพอายุ 2 ชม. ทุกคำตอบ (S9)
//    ตัวย่อข้ามสาขา (กลุ่มที่ตั้งสาขาเดี่ยวไว้) = log step 'xbranch' { gid4, from, to, result } เท่านั้น (S15)
//    คำสั่งค้น !ทะเบียน / !ทบ / !โทร: เฉพาะกลุ่ม approved ที่ lookupEnabled === true (อื่น = เงียบ 0 อ่าน) · อ่าน lineLookup/
//    แล้ว jobs ของสาขาด้วย createdAt >= now-90d + orderBy + limit · เพดาน 300 เอกสาร/คำสั่ง · cooldown 10 วิ + 30 ครั้ง/ชม./กลุ่ม
//    เจอ 1 คัน = ชุด message เดียวกับ !<ตัวย่อ><คิว> <วันที่> ของใบนั้น · log ของการค้น: step 'lookup' { gid4, type, mode, n, result, ms }
//    ห้ามทะเบียน เบอร์ ชื่อ hash groupId เต็ม (C13)
'use strict';
const { verifySignature } = require('./signature.js');
const { parseCommand, parseLookup, BRANCH_PREFIX } = require('./command.js');
const { branchName } = require('./approvalConfig.js');
const { thaiDayRangeUtc, shiftDay, fmtThaiDate, fmtThaiDateTime, fmtThaiTime, TH_OFFSET_MS, DAY_MS } = require('./dates.js');
const { thaiDayKey } = require('./approvalCore.js');
const { readTotals, buildTotalText } = require('./totalNow.js');
const FLEX = require('./approvalFlex.js');
const FLEX_MORE = require('./approvalFlexMore.js');
const { readMonth, monthText, parseManual, loadManualFile } = require('./monthTotal.js');
const { readPending, pendingText } = require('./pendingList.js');

const GROUP_ID_RE = /^C[0-9a-f]{32}$/;
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const PHOTO_FILE_RE = /^[A-Za-z0-9_-]{1,128}\.(jpe?g|png)$/i;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // ไม่มี 0 O 1 I L (S2 / UX U1)

const EVENT_MAX_AGE_MS = 5 * 60 * 1000;       // S3 (ค)
const DEDUPE_TTL_MS = 10 * 60 * 1000;         // ข้อ 6.6
const RATE_WINDOW_MS = 60 * 1000;             // C28
const RATE_MAX = 20;
const NOTICE_EVERY_MS = 60 * 60 * 1000;       // "ยังไม่ได้รับอนุญาต" ชั่วโมงละครั้ง (B2) · lastSeenAt ด้วย (S3 ง)
const PENDING_MAX = 20;                       // B10
const PENDING_FRESH_MS = 24 * 3600 * 1000;    // S3 (ก) pending ที่เก่ากว่า 24 ชม. ไม่นับเพดาน
const SIGNED_URL_TTL_MS = 2 * 3600 * 1000;    // line-bot-branch-lookup ข้อ 11.2 / S9: 2 ชม. ทุกคำตอบ (เดิม 24 ชม. · ข้อ 6.5)
const IMAGE_BUDGET_MS = 9000;                 // ข้อ 6.6 / C23 · เดิม 15000 (H1: สองคำสั่งต้องจบใน ~20 วิ)
const DB_TIMEOUT_MS = 5000;                   // H2: Firestore ค้าง -> ตัดที่ 5 วิ แล้วตอบ dbDown
const EVENTS_DEADLINE_MS = 20000;             // H1: เวลารวมของทุก event ใน POST เดียว ก่อนตอบ 200
const REPLY_RESERVE_MS = 4000;                // M5-d: เผื่อเวลา reply ก่อน deadline รวม
const MEMBER_COUNT_TIMEOUT_MS = 4000;         // M5-a / join: getGroupMemberCount / getGroupSummary
const CLAIM_RELEASE_MS = 2000;                // M5-d: ลบ lineBotState/evt_<id> แบบ best effort
const MAX_PHOTOS = 8;                         // = JOB_SHARE_MAX_PHOTOS ของแอป
const MAX_PHOTO_ROWS_CHECKED = 40;
const MAX_URL_LEN = 2000;                     // LINE image URL
const MAX_FLEX_URI_LEN = 1000;                // LINE uri action
const MAX_TEXT_LEN = 5000;                    // LINE text message
const MAX_GROUP_NAME = 100;
const TOTAL_COOLDOWN_MS = 30 * 1000;          // !ยอด ต่อกลุ่ม (TS1)
const TOTAL_MIN_BUDGET_MS = 1000;             // TB3: งบอ่านยอดเหลือน้อยกว่านี้ = dbDown ทันที
const MONTH_COOLDOWN_MS = 60 * 1000;          // !ยอดเดือน ต่อกลุ่ม (MB5) · ตัวกันต้นทุนจริงคือ cache apprMonth_ (MB1)
const PENDING_COOLDOWN_MS = 30 * 1000;        // !ค้าง ต่อกลุ่ม (MS-S3)
const MONTH_CMDS = ['!ยอดเดือน', '！ยอดเดือน'];
const PENDING_CMDS = ['!ค้าง', '！ค้าง'];
// line-bot-branch-lookup
const GROUP_BRANCHES = ['donmueang', 'wongwianyai', 'samutsakhon', 'all'];   // ค่าที่ยอมของ lineGroups.branch (= firestore.rules)
const ABBR_BRANCHES = ['donmueang', 'wongwianyai', 'samutsakhon'];            // ลำดับในข้อความ ด ว ส
const BRANCH_ID_RE = /^[a-z0-9]{1,40}$/;
const LOOKUP_DAYS = 90;                       // = MAX_DAYS_BACK
const LOOKUP_COOLDOWN_MS = 10 * 1000;         // 6.2.4: 1 ครั้ง / 10 วิ / กลุ่ม
const LOOKUP_HOURLY_MAX = 30;                 // 6.2.4: 30 ครั้ง / ชม. / กลุ่ม
const LOOKUP_NOTICE_MS = 60 * 1000;           // ข้อความ "ค้นถี่เกินไป" ไม่เกิน 1 ครั้ง / นาที / กลุ่ม
const LOOKUP_MAX_READS = 300;                 // PM ข้อ 3 / C14: เอกสารที่อ่านได้ต่อคำสั่งค้น 1 ครั้ง (ไม่นับ lineGroups / lineBotState)
const LOOKUP_HITS = 6;                        // lineLookup ต่อสาขา (เกิน 5 = "พบมากกว่า 5 คัน")
const LOOKUP_MAX_CARS = 5;
const LOOKUP_JOBS_PER_CAR = 20;               // ใบล่าสุดของรถ (เผื่อใบที่ลบ)
const LOOKUP_JOBS_PER_CUSTOMER = 50;          // ใบของลูกค้า -> รถหลายคัน · ได้เต็ม limit = "ผลอาจไม่ครบ"
const LOOKUP_HIST_MAX = 50;                   // ประวัติในคำตอบเต็ม (ลูกค้าเดิม / ครั้งก่อน) เฉพาะ path การค้น

// คำสถานะเดียวกับบรรทัดปิดของ buildLineSummaryText (CLOSING) — ใช้เฉพาะรายการย่อ U2.7
const CLOSING = { received: 'รอเช็ค', inspecting: 'รอเช็ค', quoted: 'รอลูกค้าตัดสินใจ', approved: 'อนุมัติ',
  scheduled: 'นัดวันมาทำ', rejected: 'ไม่อนุมัติ', repairing: 'กำลังซ่อม', aligning: 'รอตั้งศูนย์',
  ready: 'พร้อมส่ง', delivered: 'ส่งแล้ว', carout: 'เอารถลง' };

// ฟิลด์ที่ต้องใช้จริง (ใบงานพกลายเซ็น base64 มาทั้งก้อน · BR-1 ก)
const DAY_FIELDS = ['queueNo', 'createdAt', 'deletedAt', 'jobNumber', 'vehicleId', 'customerId', 'status'];
const HISTORY_FIELDS = ['jobNumber', 'createdAt', 'deletedAt', 'status', 'vehicleId', 'customerId',
  'partsNeeded', 'discountType', 'discountValue', 'priceEstimate'];

// ---------------------------------------------------------------- ข้อความ (UX U2)
const T = {
  joined: code => 'Bot ร้าน POWER GROUP เข้ากลุ่มแล้ว\nกลุ่มนี้ยังใช้งานไม่ได้ ต้องให้แอดมินอนุมัติก่อน\n\nรหัสกลุ่ม: ' + code +
    '\n\nแอดมิน: เปิดแอพ GSMS → ตั้งค่า → กลุ่ม LINE\nแล้วกด "อนุมัติกลุ่มนี้" ที่รหัส ' + code +
    '\n\nอนุมัติแล้ว พิมพ์ !เลขคิว เช่น !4 หรือ !4 20/10',
  pending: code => 'กลุ่มนี้ยังไม่ได้รับอนุมัติ (รหัส ' + code + ')\nให้แอดมินอนุมัติในแอพ GSMS → ตั้งค่า → กลุ่ม LINE',
  denied: 'กลุ่มนี้ยังไม่ได้รับอนุญาตให้ดูข้อมูลคิว\nติดต่อแอดมินร้าน',
  notGroup: 'ใช้คำสั่งนี้ได้เฉพาะในกลุ่มร้านที่ลงทะเบียนแล้ว',
  badDate: 'วันที่ไม่ถูกต้อง พิมพ์แบบ !4 หรือ !4 20/10',
  tooOld: 'ดูย้อนหลังได้ไม่เกิน 90 วัน\nใบเก่ากว่านั้นเปิดดูในแอพ',
  dbDown: 'ระบบดึงข้อมูลไม่ได้ตอนนี้ ลองใหม่อีกครั้ง',
  notFound: (q, date, prev) => 'ไม่พบคิว ' + q + ' ของวันที่ ' + date + '\nคิวของวันอื่น พิมพ์แบบ !' + q + ' ' + prev,
  timeout: typed => '※ ส่งแค่ข้อความ เตรียมรูปไม่ทันเวลา\nลองพิมพ์ ' + typed + ' ใหม่อีกครั้ง',
  totalOff: 'ยังไม่ได้เปิดบอทสรุปยอด',
  joinFailed: 'Bot ลงทะเบียนกลุ่มนี้ไม่สำเร็จ (ระบบขัดข้องชั่วคราว)\nให้นำ Bot ออกจากกลุ่ม แล้วเชิญเข้ามาใหม่อีกครั้ง\n\nถ้ายังไม่ได้ แจ้งแอดมินร้าน',
  // line-bot-branch-lookup (UX U-B) · ห้ามใส่ !ทะเบียน / !โทร ใน joined (6.2.1 ไม่โฆษณาฟีเจอร์)
  otherBranches: 'คิวสาขาอื่น: !ด4 ดอนเมือง · !ว4 วงเวียนใหญ่ · !ส4 สมุทรสาคร',
  lookupHelp: 'ค้นทะเบียน: !ทะเบียน 1กข1234 หรือ !ทะเบียน 1234\nค้นเบอร์: !โทร 0812345678 (พิมพ์ครบทุกหลัก)',
  lookupCool: 'ค้นถี่เกินไป รอสักครู่\nค้นได้ 1 ครั้งทุก 10 วินาที ไม่เกิน 30 ครั้งต่อชั่วโมง',
  noJob90: 'ไม่มีใบงานใน 90 วัน ดูในแอพ',
  tooManyPlate: 'พบมากกว่า 5 คัน พิมพ์ทะเบียนให้ครบ เช่น !ทะเบียน 1กข1234',
  tooManyPhone: 'พบมากกว่า 5 คัน ดูในแอพ',
  partial: '※ ผลอาจไม่ครบ ดูในแอพ'
};
T.joined = (base => code => base(code) + '\n' + T.otherBranches)(T.joined);

function errCode(e){
  const c = e && e.code;
  return (typeof c === 'number' || typeof c === 'string') ? String(c).slice(0, 40) : 'error';
}
function isAlreadyExists(e){
  const c = e && e.code;
  return c === 6 || c === '6' || c === 'already-exists' || c === 'ALREADY_EXISTS';
}
// error ชั่วคราวของ Firestore (M5-d): timeout ของ withTimeout / UNAVAILABLE / ABORTED / INTERNAL / DEADLINE_EXCEEDED
const TRANSIENT_CODES = ['deadline-exceeded', 'unavailable', 'aborted', 'internal',
  'DEADLINE_EXCEEDED', 'UNAVAILABLE', 'ABORTED', 'INTERNAL', '4', '10', '13', '14'];
function isTransient(e){
  const c = e && e.code;
  return (typeof c === 'number' || typeof c === 'string') && TRANSIENT_CODES.indexOf(String(c)) >= 0;
}
function headerOf(req, name){
  if(req && typeof req.get === 'function'){ const v = req.get(name); if(v !== undefined) return v; }
  const h = (req && req.headers) || {};
  return h[name] !== undefined ? h[name] : h[name.toLowerCase()];
}
function sendStatus(res, code){
  try { res.status(code).send(code === 200 ? 'OK' : ''); } catch(e){ try { res.end(); } catch(e2){} }
}
function randomCode(taken){
  const crypto = require('crypto');
  for(let tries = 0; tries < 50; tries++){
    let s = '';
    for(let i = 0; i < 4; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if(!taken.has(s)) return s;
  }
  return null;
}
function str(v){ return v === undefined || v === null ? '' : String(v); }
// Promise ที่ไม่จบใน ms -> reject ด้วย code 'deadline-exceeded' (ผู้เรียกทุกจุดมีทาง catch -> dbDown อยู่แล้ว)
function withTimeout(p, ms){
  let timer = null;
  const t = new Promise((_, rej) => {
    timer = setTimeout(() => { const e = new Error('timeout'); e.code = 'deadline-exceeded'; rej(e); }, ms);
    if(timer && timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve(p), t]).finally(() => { if(timer) clearTimeout(timer); });
}
function byCreatedAt(a, b){
  const x = str(a.createdAt), y = str(b.createdAt);
  if(x !== y) return x < y ? -1 : 1;
  const i = str(a.id || a.__id), j = str(b.id || b.__id);
  return i < j ? -1 : i > j ? 1 : 0;
}

// เทียบเลขคิวแบบเดียวกับ sameQueueNo ของแอป ("04" = "4" · "A4" ≠ "4") — ใช้เมื่อไฟล์ร่วมไม่ได้ส่งมา
function localSameQueueNo(a, b){
  const A = str(a).trim(), B = str(b).trim();
  if(!A || !B) return false;
  if(A.toLowerCase() === B.toLowerCase()) return true;
  if(/^\d+$/.test(A) && /^\d+$/.test(B)) return Number(A) === Number(B);
  return false;
}

// path ภาพที่ยอมเซ็น (S5 · C18 · line-bot-branch-lookup S7/S8): ไม่มี .. % // \ · ยาว ≤ 300 · ชื่อไฟล์ผ่าน PHOTO_FILE_RE
//   ใบดอนเมือง (branch ไม่ส่ง / 'donmueang') = jobPhotos/{jobId}/ หรือ jobPrints/{jobId}/ ที่รากเท่านั้น
//   ใบสาขาอื่น = branches/{branch}/jobPhotos|jobPrints/{jobId}/ ของสาขาเดียวกับใบงานเท่านั้น
function storagePrefix(branch){
  if(branch === undefined || branch === null || branch === 'donmueang') return '';
  return typeof branch === 'string' && BRANCH_ID_RE.test(branch) ? 'branches/' + branch + '/' : null;
}
function safePhotoPath(p, jobId, branch){
  if(typeof p !== 'string' || p.length > 300) return null;
  if(/\.\.|%|\/\/|\\/.test(p)) return null;
  if(typeof jobId !== 'string' || !DOC_ID_RE.test(jobId)) return null;
  const root = storagePrefix(branch);
  if(root === null) return null;
  for(const dir of ['jobPhotos/', 'jobPrints/']){
    const pre = root + dir + jobId + '/';
    if(p.indexOf(pre) === 0) return PHOTO_FILE_RE.test(p.slice(pre.length)) ? p : null;
  }
  return null;
}
const colPath = (branch, c) => (!branch || branch === 'donmueang') ? c : 'branches/' + branch + '/' + c;
// d/m (เวลาไทย) ของ ISO สำหรับคำสั่งที่ Bot แนะนำ (!ว4 20/10)
function thaiDM(iso){
  const t = Date.parse(iso);
  if(!isFinite(t)) return null;
  const u = new Date(t + TH_OFFSET_MS);
  return { y: u.getUTCFullYear(), m: u.getUTCMonth() + 1, d: u.getUTCDate() };
}

// ---------------------------------------------------------------- ตัวสร้าง handler
function createHandler(deps){
  if(!deps || !deps.db || !deps.bucket || !deps.line) throw new Error('createHandler: ต้องมี db / bucket / line');
  const db = deps.db, bucket = deps.bucket, line = deps.line;
  const now = typeof deps.now === 'function' ? deps.now : () => new Date();
  const nowMs = () => now().getTime();
  const logFn = typeof deps.log === 'function' ? deps.log : function(){};
  const imageBudgetMs = deps.imageBudgetMs > 0 ? deps.imageBudgetMs : IMAGE_BUDGET_MS;
  const dbTimeoutMs = deps.dbTimeoutMs > 0 ? deps.dbTimeoutMs : DB_TIMEOUT_MS;
  const eventsDeadlineMs = deps.eventsDeadlineMs > 0 ? deps.eventsDeadlineMs : EVENTS_DEADLINE_MS;
  const dbq = p => withTimeout(p, dbTimeoutMs);   // ห่อทุกการเรียก Firestore
  const S = deps.shared || require('../shared/lineSummary.js');
  for(const k of ['formatLineSummary', 'pickLastService', 'fmtDateBEBangkok', 'jobGrandTotal'])
    if(typeof S[k] !== 'function') throw new Error('shared/lineSummary.js ไม่มี ' + k);
  const sameQueueNo = typeof S.sameQueueNo === 'function' ? S.sameQueueNo : localSameQueueNo;
  // !ยอด: สวิตช์ต้องเป็น true เป๊ะ · ไฟล์ร่วมขาดตัวคิดเงิน = ปิดคำสั่งนี้ (ไม่ throw — !คิว ต้อง deploy ได้เสมอ · TB10)
  const totalOn = deps.totalCommandEnabled === true &&
    ['jobBestPrice', 'jobHasPricedLines', 'fmtMoney'].every(k => typeof S[k] === 'function');
  const apprCfg = deps.approvalConfig;
  const totalBranches = apprCfg && apprCfg.enabled === true && Array.isArray(apprCfg.branches) ? apprCfg.branches.slice() : [];

  // สถานะในหน่วยความจำของ instance (best effort · maxInstances 2 = หลุดได้ไม่เกิน 2 เท่า · BR-5)
  const rate = new Map();        // key -> [เวลา]
  const notices = new Map();     // groupId -> เวลาที่ตอบ "ยังไม่ได้รับอนุญาต" ล่าสุด
  const seenWrites = new Map();  // groupId -> เวลาที่เขียน lastSeenAt ล่าสุด
  const totalCooldown = new Map(); // groupId -> เวลาที่เริ่มอ่านยอดของ !ยอด ล่าสุด
  // !ยอดเดือน / !ค้าง: สวิตช์ true เป๊ะ + ไฟล์ร่วมมีตัวคิดเงิน · Map cooldown ของใครของมัน (ไม่ใช้ร่วมกับ !ยอด · MB5)
  const moneyShared = ['jobBestPrice', 'jobHasPricedLines', 'fmtMoney'].every(k => typeof S[k] === 'function');
  const monthManual = Object.prototype.hasOwnProperty.call(deps, 'monthManual') ? parseManual(deps.monthManual) : loadManualFile();
  const REPORTS = {
    month: { on: deps.monthCommandEnabled === true && moneyShared, cmds: MONTH_CMDS, cooldownMs: MONTH_COOLDOWN_MS, cooldown: new Map(),
      read: n => readMonth(db, totalBranches, n, S, monthManual), flex: r => FLEX_MORE.buildMonthFlex(r, S), text: r => monthText(r, S) },
    pending: { on: deps.pendingCommandEnabled === true && moneyShared, cmds: PENDING_CMDS, cooldownMs: PENDING_COOLDOWN_MS, cooldown: new Map(),
      read: n => readPending(db, totalBranches, n, S), flex: r => FLEX_MORE.buildPendingFlex(r, S), text: r => pendingText(r, S) }
  };

  // line-bot-branch-lookup: สาขาที่ Bot รู้จัก = approvalbot.config.json branches (parseApprovalConfig เก็บไว้แม้บอทยอดปิด)
  const botBranches = apprCfg && Array.isArray(apprCfg.branches)
    ? apprCfg.branches.filter(b => typeof b === 'string' && BRANCH_ID_RE.test(b)) : [];
  const lookupHits = new Map();     // groupId -> [เวลาที่เริ่มค้น] ใน 1 ชม. (cooldown 10 วิ + เพดาน 30)
  const lookupNotices = new Map();  // groupId -> เวลาที่ตอบ "ค้นถี่เกินไป" ล่าสุด

  function log(step, info){
    try { logFn('lineWebhook', Object.assign({ step }, info || {})); } catch(e){}
  }
  function trimMap(m, max){
    let over = m.size - max;
    if(over <= 0) return;
    for(const k of Array.from(m.keys())){ if(over-- <= 0) break; m.delete(k); }
  }
  function rateLimited(key){
    const t = nowMs();
    const list = (rate.get(key) || []).filter(x => t - x < RATE_WINDOW_MS);
    if(list.length >= RATE_MAX){ rate.set(key, list); return true; }
    list.push(t); rate.set(key, list); trimMap(rate, 500);
    return false;
  }
  async function claimEvent(ev){
    // กันซ้ำข้าม instance: create() ล้มแบบ atomic ถ้าเคยทำแล้ว (C24)
    const id = ev.webhookEventId;
    if(typeof id !== 'string' || !EVENT_ID_RE.test(id)){ log('no-event-id', {}); return false; }
    try {
      await dbq(db.collection('lineBotState').doc('evt_' + id).create({
        at: now().toISOString(), expireAt: new Date(nowMs() + DEDUPE_TTL_MS) }));
      return true;
    } catch(e){
      if(isAlreadyExists(e)){ log('duplicate', {}); return false; }
      log('dedupe-error', { code: errCode(e) });
      return true;   // ฐานข้อมูลสะดุด: ทำต่อ ถ้าอ่านไม่ได้จริงจะได้ข้อความ dbDown
    }
  }
  async function reply(ev, messages, info){
    const token = ev.replyToken;
    if(typeof token !== 'string' || !token || !messages.length) return;
    try {
      await line.reply(token, messages.slice(0, 5));
      log('replied', Object.assign({ messages: messages.length }, info || {}));
    } catch(e){
      log('reply-error', Object.assign({ code: errCode(e) }, info || {}));
    }
  }
  const textMsg = t => ({ type: 'text', text: str(t).slice(0, MAX_TEXT_LEN) });

  // ---------------------------------------------------------- join (ส่วน B)
  // คืน 'ok' | 'skip' (เงียบ) | 'retry' (ล้มชั่วคราว — ผู้เรียกตอบ T.joinFailed + คืน claim)
  async function onJoin(ev, deadlineAt){
    const src = ev.source || {};
    if(src.type !== 'group' || !GROUP_ID_RE.test(src.groupId || '')){ log('join-ignored', {}); return 'skip'; }
    const gid = src.groupId;
    const ref = db.collection('lineGroups').doc(gid);
    // network §2: timeout แต่ละขั้นไม่เกินเวลาที่เหลือ (เผื่อ reply REPLY_RESERVE_MS)
    const left = () => Math.max(1, Math.min(dbTimeoutMs, (deadlineAt || Infinity) - nowMs() - REPLY_RESERVE_MS));
    const dbj = p => withTimeout(p, left());
    const fail = (step, e) => {
      const transient = isTransient(e);
      log('join-error', { gid, step, code: errCode(e), transient });
      return transient ? 'retry' : 'skip';
    };
    let snap;
    try { snap = await dbj(ref.get()); } catch(e){ return fail('get', e); }
    if(snap.exists){ log('join-existing', { gid }); return 'skip'; }       // ไม่ทับคำตัดสินของแอดมิน
    // ชื่อกลุ่ม + จำนวนสมาชิก (S2) ทำพร้อมกับ query pending · เรียกไม่สำเร็จ join ยังต้องสำเร็จ (ไม่ใส่ฟิลด์)
    const lineTo = Math.min(MEMBER_COUNT_TIMEOUT_MS, left());
    const [pendR, sum, cnt] = await Promise.all([
      dbj(db.collection('lineGroups').where('status', '==', 'pending').select('firstSeenAt', 'code').get())
        .then(v => ({ v }), e => ({ e })),
      withTimeout(Promise.resolve().then(() => line.getGroupSummary(gid)), lineTo)
        .catch(e => { log('summary-error', { gid, code: errCode(e) }); return null; }),
      typeof line.getGroupMemberCount === 'function'
        ? withTimeout(Promise.resolve().then(() => line.getGroupMemberCount(gid)), lineTo)
          .catch(e => { log('member-count-error', { gid, code: errCode(e) }); return null; })
        : null
    ]);
    if(pendR.e) return fail('pending', pendR.e);
    const pend = pendR.v;
    const t = nowMs();
    let fresh = 0; const taken = new Set();
    pend.docs.forEach(d => {
      const x = d.data() || {};
      if(x.code) taken.add(String(x.code));
      const at = Date.parse(x.firstSeenAt);
      if(!isFinite(at) || t - at < PENDING_FRESH_MS) fresh++;
    });
    if(fresh >= PENDING_MAX){ log('join-cap', { gid, pending: fresh }); return 'skip'; }  // B10: ไม่สร้าง ไม่ตอบ
    const code = randomCode(taken);
    if(!code){ log('join-nocode', { gid }); return 'skip'; }
    const name = str(sum && sum.groupName).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_GROUP_NAME);
    const iso = new Date(t).toISOString();
    const doc = { name, code, status: 'pending', firstSeenAt: iso, lastSeenAt: iso };
    const count = cnt && Number(cnt.count);
    if(Number.isInteger(count) && count >= 0 && count <= 100000) doc.memberCount = count;
    try {
      // create() เท่านั้น: เอกสารที่มีอยู่แล้ว (revoked / approved) จะไม่ถูกทับ (S3 ข)
      await dbj(ref.create(doc));
    } catch(e){
      if(isAlreadyExists(e)){ log('join-existing', { gid }); return 'skip'; }
      // M5-d: คำตอบอาจหายทั้งที่เขียนสำเร็จ -> get ซ้ำก่อนสรุป (ไม่งั้นเชิญใหม่จะเจอ join-existing เงียบตลอดไป)
      let again = null;
      try { again = await dbj(ref.get()); } catch(e2){ log('join-recheck-error', { gid, code: errCode(e2) }); }
      const x = again && again.exists ? (again.data() || {}) : null;
      if(!(x && x.code === code && x.firstSeenAt === iso)) return fail('create', e);
      log('join-recovered', { gid, code: errCode(e) });
    }
    seenWrites.set(gid, t);
    await reply(ev, [textMsg(T.joined(code))], { gid, result: 'joined' });
    return 'ok';
  }
  async function releaseClaim(ev){
    const id = ev.webhookEventId;
    if(typeof id !== 'string' || !EVENT_ID_RE.test(id)) return;
    try { await withTimeout(db.collection('lineBotState').doc('evt_' + id).delete(), CLAIM_RELEASE_MS); log('claim-released', {}); }
    catch(e){ log('claim-release-error', { code: errCode(e) }); }
  }

  // ---------------------------------------------------------- สมาชิกเข้า/ออก (bugfix-round2 M5-a)
  // ไม่ claim (เขียนซ้ำได้ ผลเหมือนเดิม) · ไม่ reply · ห้ามอ่าน ev.joined / ev.left (มี userId)
  async function onMemberChange(ev, deadlineAt){
    const src = ev.source || {};
    const type = ev.type === 'memberJoined' ? 'joined' : 'left';
    if(src.type !== 'group' || !GROUP_ID_RE.test(src.groupId || '')){ log('member-ignored', { type }); return; }
    const gid = src.groupId;
    if(rateLimited('member:' + gid)){ log('member-rate-limited', { gid, type }); return; }
    const ref = db.collection('lineGroups').doc(gid);
    let snap;
    try { snap = await dbq(ref.get()); } catch(e){ log('member-error', { gid, type, step: 'get', code: errCode(e) }); return; }
    if(!snap.exists){ log('member-unknown', { gid, type }); return; }      // ไม่สร้างเอกสาร (M5-a2)
    let count = null;
    if(typeof line.getGroupMemberCount === 'function'){
      const to = Math.max(1, Math.min(MEMBER_COUNT_TIMEOUT_MS, (deadlineAt || Infinity) - nowMs() - 1000));
      try {
        const r = await withTimeout(Promise.resolve().then(() => line.getGroupMemberCount(gid)), to);
        const n = r && Number(r.count);
        if(Number.isInteger(n) && n >= 0 && n <= 100000) count = n;
      } catch(e){ log('member-count-error', { gid, type, code: errCode(e) }); }
    }
    const patch = { memberChangedAt: now().toISOString() };     // นับไม่ได้ก็ยังเขียน (สัญญาณหลัก)
    if(count !== null) patch.memberCount = count;
    try { await dbq(ref.update(patch)); }
    catch(e){ log('member-error', { gid, type, step: 'update', code: errCode(e) }); return; }
    log('member-changed', { gid, type, counted: count !== null });
  }

  // ---------------------------------------------------------- ข้อความ (ส่วน C)
  async function onMessage(ev, deadlineAt){
    const msg = ev.message || {};
    if(msg.type !== 'text') return;                       // สติกเกอร์ / รูป = เงียบ
    const report = reportOf(msg.text);                   // สวิตช์ปิด = null -> ไหลต่อเหมือนเดิม (0 I/O · MS-S7)
    if(report) return onReport(ev, deadlineAt, report);
    if(totalOn && isTotalCmd(msg.text)) return onTotal(ev, deadlineAt);   // เทียบสตริงตรงก่อน parseCommand (TB10)
    const lk = parseLookup(msg.text);                     // !ทะเบียน / !ทบ / !โทร (line-bot-branch-lookup ข้อ 5)
    if(lk) return onLookup(ev, deadlineAt, lk);
    const cmd = parseCommand(msg.text, now());
    if(!cmd) return;                                       // ไม่ใช่คำสั่ง = เงียบ ไม่ log ข้อความ
    const src = ev.source || {};
    if(src.type !== 'group'){
      // แชท 1:1 / room: ไม่อ่านอะไรเลย (S4) · key ของ rate limit ไม่ได้ใช้ตัดสินสิทธิ์
      const key = src.type === 'room' ? 'room:' + str(src.roomId) : 'user:' + str(src.userId);
      if(rateLimited(key)) return;
      if(!(await claimEvent(ev))) return;
      await reply(ev, [textMsg(T.notGroup)], { result: 'not-group', source: src.type === 'room' ? 'room' : 'user' });
      return;
    }
    const gid = src.groupId;
    if(!GROUP_ID_RE.test(gid || '')){ log('bad-group-id', {}); return; }
    // S15: log บอกแค่ชนิดคำสั่ง + ตัวย่อสาขา · ห้าม cmd.typed (มีเลขคิว · ผูกกับ log xbranch ได้)
    const cl = cmd.prefix ? { gid, cmd: 'queue', abbr: BRANCH_PREFIX[cmd.prefix] || '' } : { gid, cmd: 'queue' };
    if(rateLimited('group:' + gid)){ log('rate-limited', { gid }); return; }
    if(!(await claimEvent(ev))) return;

    // whitelist อ่านจาก Firestore ทุกครั้ง (ยกเลิกสิทธิ์มีผลทันที · B7)
    let group;
    try { const s = await dbq(db.collection('lineGroups').doc(gid).get()); group = s.exists ? (s.data() || {}) : null; }
    catch(e){ log('group-error', { gid, code: errCode(e) }); await reply(ev, [textMsg(T.dbDown)], { gid, result: 'db-down' }); return; }

    const allowed = !!group && group.status === 'approved';
    if(!allowed){
      const t = nowMs(), last = notices.get(gid);
      if(last !== undefined && t - last < NOTICE_EVERY_MS){ log('not-allowed-quiet', { gid }); return; }
      notices.set(gid, t); trimMap(notices, 500);
      if(group) await touchLastSeen(gid);
      const isPending = !!group && group.status === 'pending' && /^[A-Z0-9]{4}$/.test(str(group.code));
      await reply(ev, [textMsg(isPending ? T.pending(group.code) : T.denied)], Object.assign({}, cl, { result: 'not-allowed' }));
      return;
    }
    await touchLastSeen(gid);

    // สาขาของกลุ่ม (line-bot-branch-lookup ข้อ 4.2) · ค่าผิด = ปฏิเสธ ไม่เดาเป็นดอนเมือง (A6)
    const gb = groupBranchOf(group);
    if(gb === null){
      log('bad-branch', { gid });
      await reply(ev, [textMsg(T.denied)], Object.assign({}, cl, { result: 'bad-branch' }));
      return;
    }
    if(cmd.kind === 'bad-date'){ await reply(ev, [textMsg(T.badDate)], Object.assign({}, cl, { result: 'bad-date' })); return; }
    if(cmd.kind === 'too-old'){ await reply(ev, [textMsg(T.tooOld)], Object.assign({}, cl, { result: 'too-old' })); return; }
    const target = cmd.prefix || gb;                       // ตัวย่อชนะเสมอ
    if(target === 'all'){ await reply(ev, [textMsg(askBranchText(cmd))], Object.assign({}, cl, { result: 'ask-branch' })); return; }
    if(!branchOpen(target)){ await reply(ev, [textMsg(notOpenText(target, cmd.queue))], Object.assign({}, cl, { result: 'branch-closed' })); return; }
    // ใส่ชื่อสาขาเมื่อไม่ใช่ดอนเมือง หรือพิมพ์ตัวย่อ · ดอนเมืองไม่มีตัวย่อ = ข้อความเดิมทุกตัวอักษร (B1)
    const ctx = { branch: target, label: !!cmd.prefix || target !== 'donmueang' };
    const out = await answerQuery(cmd, { gid }, deadlineAt, ctx);
    // S15: ตัวย่อข้ามสาขาของกลุ่มที่ตั้งสาขาเดี่ยวไว้ · log ไม่มีเลขคิว ชื่อ เบอร์ ทะเบียน jobId
    const own = typeof group.branch === 'string' && ABBR_BRANCHES.indexOf(group.branch) >= 0 ? group.branch : null;
    if(cmd.prefix && own && cmd.prefix !== own){
      const r = out.info && out.info.result;
      log('xbranch', { gid4: gid.slice(-4), from: own, to: target,
        result: r === 'not-found' ? 'notfound' : r === 'duplicate' ? 'dup' : (r === 'db-down' || r === 'format-error') ? 'error' : 'found' });
    }
    await reply(ev, out.messages, Object.assign({}, cl, out.info));
  }

  // ---------------------------------------------------------- สาขา (line-bot-branch-lookup)
  function groupBranchOf(g){
    if(!Object.prototype.hasOwnProperty.call(g, 'branch') || g.branch === undefined) return 'donmueang';   // กลุ่มเดิม
    return GROUP_BRANCHES.indexOf(g.branch) >= 0 ? g.branch : null;
  }
  // ดอนเมือง (ราก) เปิดเสมอเหมือนก่อนมีสาขา · สาขาอื่นต้องอยู่ใน approvalbot.config.json branches
  function branchOpen(b){ return b === 'donmueang' || botBranches.indexOf(b) >= 0; }
  function openAbbr(){ return ABBR_BRANCHES.filter(branchOpen); }
  function askBranchText(cmd){
    const tail = cmd.dateText ? ' ' + cmd.dateText : '';
    return ['คิว ' + cmd.queue + ' ของสาขาไหน? กลุ่มนี้ต้องใส่ตัวย่อสาขา']
      .concat(openAbbr().map(b => '!' + BRANCH_PREFIX[b] + cmd.queue + tail + ' ' + branchName(b))).join('\n');
  }
  function notOpenText(b, q){
    return 'ยังไม่เปิดสาขานี้ใน Bot (' + branchName(b) + ')\nใช้ได้: ' +
      openAbbr().map(x => '!' + BRANCH_PREFIX[x] + q + ' ' + branchName(x)).join(' · ');
  }

  // ---------------------------------------------------------- !ทะเบียน / !ทบ / !โทร (line-bot-branch-lookup ข้อ 5–6)
  // ลำดับ: 1:1/room -> notGroup · rate -> claimEvent -> lineGroups approved (ไม่ approved = คำตอบเดียวกับ !4)
  //   -> lookupEnabled === true (อื่น = เงียบ 0 อ่าน) -> สาขาผิด = denied -> คำค้นผิด = วิธีใช้ -> cooldown/ชั่วโมง -> ค้น
  // log ทุกบรรทัดใช้ gid4 · ห้ามคำค้น / คีย์ที่แปลงแล้ว / ชื่อ / เบอร์ (C13)
  async function onLookup(ev, deadlineAt, lk){
    const t0 = nowMs();
    const src = ev.source || {};
    if(src.type !== 'group'){
      const key = src.type === 'room' ? 'room:' + str(src.roomId) : 'user:' + str(src.userId);
      if(rateLimited(key)) return;
      if(!(await claimEvent(ev))) return;
      await reply(ev, [textMsg(T.notGroup)], { result: 'not-group', source: src.type === 'room' ? 'room' : 'user' });
      return;
    }
    const gid = src.groupId;
    if(!GROUP_ID_RE.test(gid || '')){ log('bad-group-id', {}); return; }
    const gid4 = gid.slice(-4);
    const lg = { gid4 };
    const base = lk.mode ? { gid4, type: lk.type, mode: lk.mode } : { gid4, type: lk.type };
    const done = (result, extra) => log('lookup', Object.assign({}, base, { result, ms: nowMs() - t0 }, extra || {}));
    if(rateLimited('group:' + gid)){ log('rate-limited', lg); return; }
    if(!(await claimEvent(ev))) return;

    let group;
    try { const s = await dbq(db.collection('lineGroups').doc(gid).get()); group = s.exists ? (s.data() || {}) : null; }
    catch(e){ done('db-down', { code: errCode(e) }); await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' }); return; }
    if(!(group && group.status === 'approved')){
      // คำตอบเดียวกับ !<คิว> ในกลุ่มนั้น (C11) · ไม่บอกว่ามีคำสั่งค้น
      const t = nowMs(), last = notices.get(gid);
      if(last !== undefined && t - last < NOTICE_EVERY_MS){ log('not-allowed-quiet', lg); return; }
      notices.set(gid, t); trimMap(notices, 500);
      if(group) await touchLastSeen(gid, gid4);
      const isPending = !!group && group.status === 'pending' && /^[A-Z0-9]{4}$/.test(str(group.code));
      await reply(ev, [textMsg(isPending ? T.pending(group.code) : T.denied)], { gid4, result: 'not-allowed' });
      return;
    }
    if(group.lookupEnabled !== true){ done('disabled'); return; }     // 6.2.1 / C10: เงียบ ไม่อ่านข้อมูลลูกค้า
    const gb = groupBranchOf(group);
    if(gb === null){
      log('bad-branch', lg);
      await reply(ev, [textMsg(T.denied)], { gid4, result: 'bad-branch' });
      return;
    }
    await touchLastSeen(gid, gid4);
    if(lk.kind !== 'lookup'){ done('help'); await reply(ev, [textMsg(T.lookupHelp)], { gid4, result: 'lookup-help' }); return; }
    const scope = gb === 'all' ? searchScopeAll() : [gb];
    if(!scope.length || (gb !== 'all' && !branchOpen(gb))){
      done('branch-closed');
      await reply(ev, [textMsg('ยังไม่เปิดสาขานี้ใน Bot (' + branchName(gb) + ')')], { gid4, result: 'branch-closed' });
      return;
    }

    // cooldown 10 วิ + 30 ครั้ง/ชม. ต่อกลุ่ม · เช็กและจองแบบ synchronous ก่อน await ของการค้น (2 event พร้อมกัน = ค้นครั้งเดียว)
    const tc = nowMs();
    const hits = (lookupHits.get(gid) || []).filter(x => tc - x < 3600 * 1000);
    const lastHit = hits.length ? hits[hits.length - 1] : undefined;
    if((lastHit !== undefined && tc - lastHit < LOOKUP_COOLDOWN_MS) || hits.length >= LOOKUP_HOURLY_MAX){
      lookupHits.set(gid, hits);
      const ln = lookupNotices.get(gid);
      if(ln !== undefined && tc - ln < LOOKUP_NOTICE_MS){ done('cooldown-quiet'); return; }
      lookupNotices.set(gid, tc); trimMap(lookupNotices, 500);
      done('cooldown');
      await reply(ev, [textMsg(T.lookupCool)], { gid4, result: 'cooldown' });
      return;
    }
    const left = (deadlineAt || Infinity) - tc - REPLY_RESERVE_MS;
    if(left < TOTAL_MIN_BUDGET_MS){ done('db-down', { code: 'no-budget' }); await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' }); return; }
    hits.push(tc); lookupHits.set(gid, hits); trimMap(lookupHits, 500);

    let found;
    try { found = await withTimeout(searchCars(lk, scope, tc), Math.max(1, Math.min(2 * dbTimeoutMs, left))); }
    catch(e){ done('db-down', { code: errCode(e) }); await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' }); return; }

    const scopeName = gb === 'all' ? 'ทุกสาขา' : branchName(gb);
    const partialLine = found.partial ? '\n' + T.partial : '';
    if(found.over){
      done('too-many', { n: found.cars.length });
      await reply(ev, [textMsg(lk.type === 'phone' ? T.tooManyPhone : T.tooManyPlate)], { gid4, result: 'too-many' });
      return;
    }
    if(!found.cars.length){
      const text = found.matched ? T.noJob90
        : (lk.type === 'phone' ? 'ไม่พบเบอร์ลงท้าย ' + lk.key.slice(-4) : 'ไม่พบทะเบียน ' + lk.key) + ' ใน 90 วัน (' + scopeName + ')';
      done(found.matched ? 'no-job' : 'not-found', { n: 0 });
      await reply(ev, [textMsg(text + partialLine)], { gid4, result: found.matched ? 'no-job' : 'not-found' });
      return;
    }
    if(found.cars.length === 1){
      const car = found.cars[0];
      if(!car.job){ done('no-job', { n: 1 }); await reply(ev, [textMsg(T.noJob90 + partialLine)], { gid4, result: 'no-job' }); return; }
      // PM ข้อ 1: ชุด message เดียวกับ !<ตัวย่อ><คิว> <วันที่> ของใบนั้น (ฟังก์ชันเดียวกัน)
      const dm = thaiDM(car.job.createdAt) || {};
      const q = str(car.job.queueNo).trim();
      const cmd = { kind: 'query', queue: q, y: dm.y, m: dm.m, d: dm.d, prefix: car.branch,
        typed: '!' + (BRANCH_PREFIX[car.branch] || '') + q + ' ' + dm.d + '/' + dm.m };
      const room = LOOKUP_MAX_READS - found.reads - 3 - MAX_PHOTO_ROWS_CHECKED;
      const ctx = { branch: car.branch, label: true,
        hist: { since: found.since, limit: Math.max(1, Math.min(LOOKUP_HIST_MAX, Math.floor(room / 2))) },
        extraStatus: found.partial ? [T.partial] : [] };
      const out = await fullAnswer(car.job.id, cmd, lg, t0, deadlineAt, ctx);
      done(out.info && out.info.result === 'db-down' ? 'db-down' : 'full', { n: 1 });
      await reply(ev, out.messages, { gid4, result: 'lookup-full' });
      return;
    }
    // 2–5 คัน: ข้อความเดียว ไม่มีภาพ ไม่มีชื่อ/เบอร์ (UX B-6)
    let text;
    try { text = await carListText(found, scopeName); }
    catch(e){ done('db-down', { code: errCode(e) }); await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' }); return; }
    done('list', { n: found.cars.length });
    await reply(ev, [textMsg(text)], { gid4, result: 'lookup-list' });
  }

  // สาขาที่กลุ่มรวมค้น: ด ว ส ที่เปิด ตามด้วยสาขาอื่นใน config
  function searchScopeAll(){
    return openAbbr().concat(botBranches.filter(b => ABBR_BRANCHES.indexOf(b) < 0));
  }

  // lineLookup -> รถ -> ใบล่าสุดใน 90 วันของแต่ละคัน · คืน { cars:[{branch, vehicleId, job|null}], over, matched, partial, reads, since }
  //   ทุก query jobs: where id ==, createdAt >= since, orderBy createdAt desc, limit, select DAY_FIELDS (S10 · ต้องมี composite index)
  //   อ่านรวมไม่เกิน LOOKUP_MAX_READS · ชนเพดาน / ได้เต็ม limit ของลูกค้า = partial
  async function searchCars(lk, scope, nowT){
    const since = new Date(nowT - LOOKUP_DAYS * DAY_MS).toISOString();
    const R = { cars: [], over: false, matched: false, partial: false, reads: 0, since };
    const room = () => LOOKUP_MAX_READS - R.reads;
    const field = lk.type === 'phone' ? 'branchPhones' : (lk.mode === 'num' ? 'branchPlateNum' : 'branchPlate');
    const op = lk.type === 'phone' ? 'array-contains' : '==';
    const snaps = await Promise.all(scope.map(b =>
      dbq(db.collection('lineLookup').where(field, op, b + '|' + lk.key).limit(LOOKUP_HITS).get())));
    const hits = [], seen = new Set();
    snaps.forEach((s, i) => {
      R.reads += s.docs.length;
      s.docs.forEach(d => {
        const x = d.data() || {};
        const id = lk.type === 'phone' ? x.customerId : x.vehicleId;
        if(x.branch !== scope[i] || typeof id !== 'string' || !DOC_ID_RE.test(id)) return;   // ไม่ข้ามสาขา
        const k = scope[i] + '/' + id;
        if(!seen.has(k)){ seen.add(k); hits.push({ branch: scope[i], id }); }
      });
    });
    if(!hits.length) return R;
    R.matched = true;
    if(hits.length > LOOKUP_MAX_CARS){ R.over = true; R.cars = hits; return R; }
    const jobsQ = (b, f, id, lim) => dbq(db.collection(colPath(b, 'jobs')).where(f, '==', id).where('createdAt', '>=', since)
      .orderBy('createdAt', 'desc').limit(lim).select(...DAY_FIELDS).get());
    const per = Math.floor(room() / hits.length);
    if(per < 1){ R.partial = true; return R; }
    if(lk.type !== 'phone'){
      const lim = Math.min(LOOKUP_JOBS_PER_CAR, per);
      const rs = await Promise.all(hits.map(h => jobsQ(h.branch, 'vehicleId', h.id, lim)));
      rs.forEach((s, i) => {
        R.reads += s.docs.length;
        const rows = s.docs.map(d => Object.assign({}, d.data() || {}, { id: d.id }));
        const job = rows.find(j => !j.deletedAt) || null;
        if(!job && rows.length >= lim) R.partial = true;
        R.cars.push({ branch: hits[i].branch, vehicleId: hits[i].id, job });
      });
    } else {
      const lim = Math.min(LOOKUP_JOBS_PER_CUSTOMER, per);
      const rs = await Promise.all(hits.map(h => jobsQ(h.branch, 'customerId', h.id, lim)));
      const byCar = new Map();
      rs.forEach((s, i) => {
        R.reads += s.docs.length;
        if(s.docs.length >= lim) R.partial = true;            // ใบเก่ากว่านี้อาจมีรถคันอื่น
        s.docs.forEach(d => {
          const j = Object.assign({}, d.data() || {}, { id: d.id });
          const vid = typeof j.vehicleId === 'string' && DOC_ID_RE.test(j.vehicleId) ? j.vehicleId : null;
          if(!vid || j.deletedAt) return;
          const k = hits[i].branch + '/' + vid;
          if(!byCar.has(k)) byCar.set(k, { branch: hits[i].branch, vehicleId: vid, job: j });   // เรียงใหม่ก่อน = ใบแรกคือล่าสุด
        });
      });
      R.cars = Array.from(byCar.values());
      if(R.cars.length > LOOKUP_MAX_CARS) R.over = true;
    }
    // ใหม่ -> เก่า · คันที่ไม่มีใบใน 90 วันไว้ท้าย
    R.cars.sort((a, b) => {
      const x = a.job ? str(a.job.createdAt) : '', y = b.job ? str(b.job.createdAt) : '';
      return x === y ? 0 : x < y ? 1 : -1;
    });
    return R;
  }

  async function carListText(found, scopeName){
    const cars = found.cars;
    const vehicles = {};
    const budget = LOOKUP_MAX_READS - found.reads;
    const want = cars.slice(0, Math.max(0, budget));
    if(want.length < cars.length) found.partial = true;
    await Promise.all(want.map(c => dbq(db.collection(colPath(c.branch, 'vehicles')).doc(c.vehicleId).get())
      .then(s => { if(s.exists) vehicles[c.branch + '/' + c.vehicleId] = s.data() || {}; })));
    const lines = ['พบ ' + cars.length + ' คัน (' + scopeName + ') พิมพ์คำสั่งเพื่อดูเต็ม'];
    cars.forEach((c, i) => {
      const v = vehicles[c.branch + '/' + c.vehicleId] || {};
      lines.push((i + 1) + ') ' + (str(v.plate).trim().slice(0, 20) || '-') + ' · ' + ((str(v.brand) + ' ' + str(v.model)).trim() || '-'));
      if(!c.job){ lines.push('   ไม่มีใบงานใน 90 วัน'); return; }
      const dm = thaiDM(c.job.createdAt);
      const q = str(c.job.queueNo).trim();
      lines.push('   ' + (dm ? fmtThaiDate(dm.y, dm.m, dm.d) : '-') + ' · คิว ' + (q || '-') + ' · ' + (CLOSING[c.job.status] || 'รอเช็ค'));
      const ab = BRANCH_PREFIX[c.branch];
      lines.push(ab && dm && /^[A-Za-z]{0,2}\d{1,3}$/.test(q) ? '   พิมพ์ !' + ab + q + ' ' + dm.d + '/' + dm.m + ' เพื่อดูเต็ม' : '   ดูในแอพ');
    });
    if(found.partial) lines.push(T.partial);
    return lines.join('\n');
  }

  // ---------------------------------------------------------- !ยอด (line-total-command)
  function isTotalCmd(text){
    if(typeof text !== 'string') return false;
    const t = text.trim();
    return t === '!ยอด' || t === '！ยอด';
  }
  // ลำดับ: 1:1/room -> notGroup · rate (นับรวม !คิว) -> claimEvent -> lineGroups approved -> บอทยอดเปิด -> cooldown -> อ่าน
  async function onTotal(ev, deadlineAt){
    const t0 = nowMs();
    const src = ev.source || {};
    if(src.type !== 'group'){
      const key = src.type === 'room' ? 'room:' + str(src.roomId) : 'user:' + str(src.userId);
      if(rateLimited(key)) return;
      if(!(await claimEvent(ev))) return;
      await reply(ev, [textMsg(T.notGroup)], { result: 'not-group', source: src.type === 'room' ? 'room' : 'user' });
      return;
    }
    const gid = src.groupId;
    if(!GROUP_ID_RE.test(gid || '')){ log('bad-group-id', {}); return; }
    const gid4 = gid.slice(-4);
    const dbDown = async code => {
      log('total', { result: 'db-down', gid4, code });
      await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' });
    };
    if(rateLimited('group:' + gid)){ log('rate-limited', { gid4 }); return; }
    if(!(await claimEvent(ev))) return;

    let group;
    try { const s = await dbq(db.collection('lineGroups').doc(gid).get()); group = s.exists ? (s.data() || {}) : null; }
    catch(e){ await dbDown(errCode(e)); return; }
    if(!(group && group.status === 'approved')){
      // คำตอบเดียวกับ !<คิว> ในกลุ่มนั้น (ไม่มีตัวเลข)
      const t = nowMs(), last = notices.get(gid);
      if(last !== undefined && t - last < NOTICE_EVERY_MS){ log('not-allowed-quiet', { gid4 }); return; }
      notices.set(gid, t); trimMap(notices, 500);
      if(group) await touchLastSeen(gid, gid4);
      const isPending = !!group && group.status === 'pending' && /^[A-Z0-9]{4}$/.test(str(group.code));
      await reply(ev, [textMsg(isPending ? T.pending(group.code) : T.denied)], { gid4, result: 'not-allowed' });
      return;
    }
    await touchLastSeen(gid, gid4);
    if(!totalBranches.length){
      log('total', { result: 'not-enabled', gid4 });
      await reply(ev, [textMsg(T.totalOff)], { gid4, result: 'not-enabled' });
      return;
    }
    // cooldown: เช็ก + ตั้งแบบ synchronous ก่อน await ของการอ่านยอด (2 event ใน POST เดียว = อ่านชุดเดียว · TS1)
    const tc = nowMs(), lastTotal = totalCooldown.get(gid);
    if(lastTotal !== undefined && tc - lastTotal < TOTAL_COOLDOWN_MS){ log('total', { result: 'cooldown', gid4 }); return; }
    // งบเวลาไม่พอ = ไม่ล็อกกลุ่ม: เช็กงบแบบ synchronous ก่อนตั้ง cooldown (ไม่มี await คั่นระหว่างเช็กกับตั้ง)
    const left = (deadlineAt || Infinity) - tc - REPLY_RESERVE_MS;
    if(left < TOTAL_MIN_BUDGET_MS){ await dbDown('no-budget'); return; }
    totalCooldown.set(gid, tc); trimMap(totalCooldown, 500);
    const n = now();
    let r;
    try { r = await withTimeout(readTotals(db, totalBranches, thaiDayKey(n), S), Math.min(dbTimeoutMs, left)); }
    catch(e){ await dbDown(errCode(e)); return; }
    // การ์ด Flex (line-flex-summary LF4) · ตรวจก่อน reply ด้วยตัวตรวจเดียวกับ pusher (FB4) · ไม่ผ่าน = text เดิม (reply ซ้ำไม่ได้)
    const totalIn = { now: n, sections: r.sections, truncated: r.truncated };
    const pick = FLEX.pickFlex([() => FLEX.buildTotalFlex(totalIn, S)], FLEX.validateFlexMessage);
    const out = pick.message || textMsg(buildTotalText(totalIn, S));
    const info = { result: r.truncated ? 'truncated' : 'ok', gid4, n: totalBranches.length, rows: r.rows, ms: nowMs() - t0, fmt: pick.message ? 'flex' : 'text' };
    if(!pick.message) info.why = pick.why;
    log('total', info);
    await reply(ev, [out], { gid4, result: 'total' });
  }

  // ---------------------------------------------------------- !ยอดเดือน / !ค้าง (line-bot-more-commands)
  function reportOf(text){
    if(typeof text !== 'string') return null;
    const t = text.trim();
    for(const step of Object.keys(REPORTS)){
      const r = REPORTS[step];
      if(r.on && r.cmds.indexOf(t) >= 0) return Object.assign({ step }, r);
    }
    return null;
  }
  // ลำดับเหมือน onTotal: 1:1/room -> notGroup · rate -> claimEvent -> lineGroups approved -> บอทยอดเปิด -> cooldown -> อ่าน -> การ์ด
  async function onReport(ev, deadlineAt, rp){
    const t0 = nowMs();
    const src = ev.source || {};
    if(src.type !== 'group'){
      const key = src.type === 'room' ? 'room:' + str(src.roomId) : 'user:' + str(src.userId);
      if(rateLimited(key)) return;
      if(!(await claimEvent(ev))) return;
      await reply(ev, [textMsg(T.notGroup)], { result: 'not-group', source: src.type === 'room' ? 'room' : 'user' });
      return;
    }
    const gid = src.groupId;
    if(!GROUP_ID_RE.test(gid || '')){ log('bad-group-id', {}); return; }
    const gid4 = gid.slice(-4);
    const dbDown = async code => {
      log(rp.step, { result: 'db-down', gid4, code });
      await reply(ev, [textMsg(T.dbDown)], { gid4, result: 'db-down' });
    };
    if(rateLimited('group:' + gid)){ log('rate-limited', { gid4 }); return; }
    if(!(await claimEvent(ev))) return;

    let group;
    try { const s = await dbq(db.collection('lineGroups').doc(gid).get()); group = s.exists ? (s.data() || {}) : null; }
    catch(e){ await dbDown(errCode(e)); return; }
    if(!(group && group.status === 'approved')){
      const t = nowMs(), last = notices.get(gid);
      if(last !== undefined && t - last < NOTICE_EVERY_MS){ log('not-allowed-quiet', { gid4 }); return; }
      notices.set(gid, t); trimMap(notices, 500);
      if(group) await touchLastSeen(gid, gid4);
      const isPending = !!group && group.status === 'pending' && /^[A-Z0-9]{4}$/.test(str(group.code));
      await reply(ev, [textMsg(isPending ? T.pending(group.code) : T.denied)], { gid4, result: 'not-allowed' });
      return;
    }
    await touchLastSeen(gid, gid4);
    if(!totalBranches.length){
      log(rp.step, { result: 'not-enabled', gid4 });
      await reply(ev, [textMsg(T.totalOff)], { gid4, result: 'not-enabled' });
      return;
    }
    // เช็กงบ + cooldown + ตั้ง cooldown แบบ synchronous (ไม่มี await คั่น) ก่อนเริ่มอ่าน (TS1 / MS-S2 / MS-S3)
    const tc = nowMs(), last = rp.cooldown.get(gid);
    if(last !== undefined && tc - last < rp.cooldownMs){ log(rp.step, { result: 'cooldown', gid4 }); return; }
    const left = (deadlineAt || Infinity) - tc - REPLY_RESERVE_MS;
    if(left < TOTAL_MIN_BUDGET_MS){ await dbDown('no-budget'); return; }
    rp.cooldown.set(gid, tc); trimMap(rp.cooldown, 500);
    const n = now();
    let r;
    try { r = await withTimeout(rp.read(n), Math.min(dbTimeoutMs, left)); }
    catch(e){ await dbDown(errCode(e)); return; }
    const pick = FLEX.pickFlex([() => rp.flex(r)], FLEX.validateFlexMessage);
    let out = pick.message;
    if(!out){
      try { out = textMsg(rp.text(r)); } catch(e){ await dbDown('text-error'); return; }
    }
    const info = { result: r.truncated ? 'truncated' : 'ok', gid4, n: totalBranches.length, rows: r.rows, ms: nowMs() - t0,
      fmt: pick.message ? 'flex' : 'text' };
    if(!pick.message) info.why = pick.why;
    log(rp.step, info);
    await reply(ev, [out], { gid4, result: rp.step });
  }

  // lastSeenAt ไม่เกินชั่วโมงละครั้งต่อกลุ่ม (S3 ง) · update() ไม่สร้างเอกสารใหม่
  // logId: ทาง !ยอด ส่ง gid4 มา เพื่อไม่ให้ groupId เต็มหลุดลง log
  async function touchLastSeen(gid, logId){
    const t = nowMs(), last = seenWrites.get(gid);
    if(last !== undefined && t - last < NOTICE_EVERY_MS) return;
    seenWrites.set(gid, t); trimMap(seenWrites, 500);
    try { await dbq(db.collection('lineGroups').doc(gid).update({ lastSeenAt: new Date(t).toISOString() })); }
    catch(e){ log('lastseen-error', logId ? { gid4: logId, code: errCode(e) } : { gid, code: errCode(e) }); }
  }

  // ---------------------------------------------------------- หาใบงาน
  // ctx = { branch, label } · lg = ตัวระบุใน log ({ gid } ของ !<คิว> เดิม / { gid4 } ของการค้น)
  async function answerQuery(cmd, lg, deadlineAt, ctx){
    const t0 = nowMs();
    const q = cmd.queue;
    const br = ctx.branch;
    const range = thaiDayRangeUtc(cmd.y, cmd.m, cmd.d);
    const dateLabel = fmtThaiDate(cmd.y, cmd.m, cmd.d);
    const prev = shiftDay(cmd.y, cmd.m, cmd.d, -1);
    let found;
    try {
      // range บนฟิลด์เดียว ห้าม where queueNo (ต้องมี composite index และ "04" ต้องเท่ากับ "4") · BR-1
      const day = await dbq(db.collection(colPath(br, 'jobs')).where('createdAt', '>=', range.start).where('createdAt', '<', range.end)
        .select(...DAY_FIELDS).get());
      found = day.docs.map(d => Object.assign({}, d.data() || {}, { id: d.id }))
        .filter(j => !j.deletedAt && sameQueueNo(j.queueNo, q));
    } catch(e){
      log('jobs-error', Object.assign({}, lg, { code: errCode(e) }));
      return { messages: [textMsg(T.dbDown)], info: { result: 'db-down' } };
    }
    if(found.length === 0){
      const text = ctx.label
        ? 'ไม่พบคิว ' + q + ' (' + branchName(br) + ') ของวันที่ ' + dateLabel + '\nคิวของวันอื่น พิมพ์แบบ !' + (BRANCH_PREFIX[br] || '') + q + ' ' + prev.d + '/' + prev.m
        : T.notFound(q, dateLabel, prev.d + '/' + prev.m);
      return { messages: [textMsg(text)], info: { found: 0, result: 'not-found', ms: nowMs() - t0 } };
    }
    if(found.length > 1) return listDuplicates(found, q, dateLabel, lg, t0, ctx);
    return fullAnswer(found[0].id, cmd, lg, t0, deadlineAt, ctx);
  }

  // หลายใบ: ข้อความเดียว ไม่มีรูป ไม่มีชื่อ/เบอร์ ทะเบียนไม่มีจังหวัด (U2.7 · C11)
  async function listDuplicates(found, q, dateLabel, lg, t0, ctx){
    found.sort(byCreatedAt);
    const vids = Array.from(new Set(found.map(j => j.vehicleId).filter(v => typeof v === 'string' && DOC_ID_RE.test(v))));
    const vehicles = {};
    await Promise.all(vids.map(v => dbq(db.collection(colPath(ctx.branch, 'vehicles')).doc(v).get())
      .then(s => { if(s.exists) vehicles[v] = s.data() || {}; }, e => log('vehicle-error', Object.assign({}, lg, { code: errCode(e) })))));
    const lines = ['คิว ' + q + (ctx.label ? ' (' + branchName(ctx.branch) + ')' : '') + ' ของวันที่ ' + dateLabel + ' มี ' + found.length + ' ใบ'];
    found.forEach((j, i) => {
      const v = vehicles[j.vehicleId] || {};
      lines.push((i + 1) + ') ' + (str(j.jobNumber).trim() || '-') + ' · ' + (str(v.plate).trim() || '-'));
      lines.push('   ' + ((str(v.brand) + ' ' + str(v.model)).trim() || '-') + ' · รับ ' + (fmtThaiTime(j.createdAt) || '-') +
                 ' · ' + (CLOSING[j.status] || 'รอเช็ค'));
    });
    lines.push('คิวนี้ซ้ำ ' + found.length + ' ใบ แก้เลขคิวในแอพให้ไม่ซ้ำแล้วพิมพ์ใหม่');
    return { messages: [textMsg(lines.join('\n'))], info: { found: found.length, result: 'duplicate', ms: nowMs() - t0 } };
  }

  // ---------------------------------------------------------- ใบเดียว: ข้อความเต็ม + ภาพ
  function summarize(prevJob){
    if(!prevJob) return null;
    if(typeof S.summarizeService === 'function') return S.summarizeService(prevJob, S.fmtDateBEBangkok);
    // แบบเดียวกับ lastServiceSummary ของแอป (ใช้เมื่อไฟล์ร่วมไม่ได้ส่ง summarizeService มา)
    const deduct = typeof S.isDeductRow === 'function' ? S.isDeductRow
      : p => !p.promoParent && Number(str(p.price).replace(/[^0-9.-]/g, '')) < 0;
    const items = (prevJob.partsNeeded || []).filter(p => p && !p.promoParent && !deduct(p))
      .map(p => str(p && p.partName).trim()).filter(Boolean);
    const priced = typeof S.jobHasPricedLines === 'function' ? S.jobHasPricedLines(prevJob) : true;
    return { jobNumber: prevJob.jobNumber || '', date: S.fmtDateBEBangkok(prevJob.createdAt), items: items.join(', '),
             price: priced ? S.jobGrandTotal(prevJob) : null };
  }
  function previousRows(rows, job){
    if(typeof S.previousServiceRows === 'function') return S.previousServiceRows(rows, job);
    // เกณฑ์เดียวกับแอป (PM-5): กรองใบที่เก่ากว่าใบนี้และไม่ลบก่อน -> เรียงใหม่ก่อน -> ตัด 20
    const vt = typeof S.usableVisitTime === 'function' ? S.usableVisitTime
      : j => { const x = j && j.createdAt ? Date.parse(j.createdAt) : NaN; return isFinite(x) && x <= Date.now() + 86400000 ? x : NaN; };
    const cutoff = vt(job);
    if(!isFinite(cutoff)) return [];
    return rows.filter(j => j && !j.deletedAt && j.id !== job.id && isFinite(vt(j)) && vt(j) < cutoff)
      .sort((a, b) => vt(b) - vt(a)).slice(0, 20);
  }

  // ctx = { branch, label, hist?, extraStatus? } · hist ({ since, limit }) มีเฉพาะ path การค้น (PM ข้อ 2 · S10)
  async function fullAnswer(jobId, cmd, lg, t0, deadlineAt, ctx){
    ctx = ctx || { branch: 'donmueang', label: false };
    const br = ctx.branch;
    const jobsCol = () => db.collection(colPath(br, 'jobs'));
    const H = ctx.hist;
    const histQ = (f, v) => H ? jobsCol().where(f, '==', v).where('createdAt', '>=', H.since).orderBy('createdAt', 'desc').limit(H.limit)
                              : jobsCol().where(f, '==', v);
    let job, vehicle, customer, seenBefore, lastService;
    try {
      const js = await dbq(jobsCol().doc(jobId).get());
      if(!js.exists) return { messages: [textMsg(T.dbDown)], info: { result: 'db-down' } };
      job = Object.assign({}, js.data() || {}, { id: jobId });
      if(job.queueNo !== undefined && job.queueNo !== null) job.queueNo = String(job.queueNo);   // BR-1 (ข)
      const vid = typeof job.vehicleId === 'string' && DOC_ID_RE.test(job.vehicleId) ? job.vehicleId : null;
      const cid = typeof job.customerId === 'string' && DOC_ID_RE.test(job.customerId) ? job.customerId : null;
      const [vs, cs, hist, cjobs] = await Promise.all([
        vid ? dbq(db.collection(colPath(br, 'vehicles')).doc(vid).get()) : null,
        cid ? dbq(db.collection(colPath(br, 'customers')).doc(cid).get()) : null,
        // !<คิว>: equality ฟิลด์เดียว ไม่ orderBy / limit (ไม่ต้องมี composite index · BR-2 · B1 ไม่เปลี่ยน)
        // การค้น: + createdAt >= now-90d + orderBy + limit (S10 · composite index ใน firestore.indexes.json)
        vid ? dbq(histQ('vehicleId', vid).select(...HISTORY_FIELDS).get()) : null,
        cid ? dbq(histQ('customerId', cid).select('deletedAt').get()) : null
      ]);
      vehicle = vs && vs.exists ? (vs.data() || {}) : {};
      customer = cs && cs.exists ? (cs.data() || {}) : {};
      const rows = hist ? hist.docs.map(d => Object.assign({}, d.data() || {}, { id: d.id })) : [];
      // ลูกค้าเดิม: ใบอื่นของลูกค้าคนนี้ที่ไม่ลบ (กรองในหน่วยความจำ · BR-2 ข) หรือรถคันนี้เคยเข้ามาก่อน
      const repeat = cjobs ? cjobs.docs.some(d => d.id !== jobId && !(d.data() || {}).deletedAt) : false;
      seenBefore = repeat || previousRows(rows, job).length > 0;
      lastService = summarize(S.pickLastService(rows, job));
    } catch(e){
      log('job-read-error', Object.assign({}, lg, { code: errCode(e) }));
      return { messages: [textMsg(T.dbDown)], info: { result: 'db-down' } };
    }

    let main;
    try {
      // ค่าที่ Bot ไม่มี (ช่องที่ช่างพิมพ์ในการ์ด) = ค่าอัตโนมัติเสมอ (ข้อ 7.2.6)
      main = S.formatLineSummary(job, { vehicle, customer, seenBefore, lastService, priceNote: '',
        prevDate: null, prevWork: null, queueFallback: '', fmtDate: S.fmtDateBEBangkok });
    } catch(e){
      log('format-error', Object.assign({}, lg, { code: errCode(e) }));
      return { messages: [textMsg(T.dbDown)], info: { result: 'format-error' } };
    }
    let grand = NaN;
    try { grand = S.jobGrandTotal(typeof S.normalizeJobForSummary === 'function' ? S.normalizeJobForSummary(job) : job); } catch(e){}

    // ภาพ: งบเวลา imageBudgetMs ถ้าไม่ทัน ส่งแค่ข้อความ (C23)
    // ไม่เกินเวลาที่เหลือของ deadline รวม (เผื่อ 1.5 วิ ให้ reply ออกทัน) — กรณีอ่าน db ช้ามาก่อนแล้ว
    let budgetMs = imageBudgetMs;
    if(isFinite(deadlineAt)) budgetMs = Math.max(0, Math.min(budgetMs, deadlineAt - nowMs() - 1500));
    let timer = null;
    const budget = new Promise(r => { timer = setTimeout(() => r(null), budgetMs); if(timer && timer.unref) timer.unref(); });
    const media = await Promise.race([
      prepareMedia(job, cmd, grand, lg, br).catch(e => { log('media-error', Object.assign({}, lg, { code: errCode(e) })); return null; }),
      budget]);
    if(timer) clearTimeout(timer);

    let status, extra = [], info;
    if(!media){
      status = [T.timeout(cmd.typed)];
      info = { found: 1, result: 'text-only-timeout' };
    } else {
      status = media.status; extra = media.messages; info = Object.assign({ found: 1, result: 'full' }, media.info);
    }
    // บรรทัดสถานะแรก = ชื่อสาขา (เมื่อไม่ใช่ดอนเมือง หรือพิมพ์ตัวย่อ / มาจากการค้น) · ดอนเมืองไม่มีตัวย่อ = ไม่มีบรรทัดนี้ (B1)
    if(ctx.label) status = ['※ สาขา' + branchName(br)].concat(status);
    if(Array.isArray(ctx.extraStatus) && ctx.extraStatus.length) status = status.concat(ctx.extraStatus);
    info.ms = nowMs() - t0;
    return { messages: [textMsg(fitText(main, status))].concat(extra).slice(0, 5), info };
  }

  // ---------------------------------------------------------- ภาพที่ปริ้นไว้ + รูปรถ
  async function meta(p){
    try { const r = await bucket.file(p).getMetadata(); return (Array.isArray(r) ? r[0] : r) || {}; }
    catch(e){ return null; }   // หาไม่เจอ = ถือว่ายังไม่ได้ปริ้น / ไฟล์หาย
  }
  // Signed URL V4 อ่านอย่างเดียว อายุ 2 ชม. (S9 · ห้ามใช้ download token URL · ข้อ 6.5) · URL ห้ามลง log
  async function sign(p){
    try {
      const r = await bucket.file(p).getSignedUrl({ version: 'v4', action: 'read', expires: nowMs() + SIGNED_URL_TTL_MS });
      const u = Array.isArray(r) ? r[0] : r;
      return typeof u === 'string' && u.indexOf('https://') === 0 && u.length <= MAX_URL_LEN ? u : null;
    } catch(e){ log('sign-error', { code: errCode(e) }); return null; }
  }
  const imageMsg = u => ({ type: 'image', originalContentUrl: u, previewImageUrl: u });
  // ของ @google-cloud/storage: customMetadata ของ Firebase อยู่ที่ metadata.metadata
  const customMeta = m => (m && (m.metadata || m.customMetadata)) || {};

  async function prepareMedia(job, cmd, grand, lg, br){
    const jobId = job.id;
    const root = storagePrefix(br);
    if(!DOC_ID_RE.test(jobId) || root === null){
      return { status: ['※ ยังไม่ได้ปริ้นใบเสนอราคา', '※ ยังไม่ได้ปริ้นใบรับรถ', '※ ใบนี้ไม่มีรูปรถ'], messages: [], info: {} };
    }
    const base = root + 'jobPrints/' + jobId + '/';   // ดอนเมือง = ราก · สาขาอื่น = branches/{b}/jobPrints/
    const [quote, receipt, photos] = await Promise.all([prepareQuote(base, grand), prepareReceipt(base), preparePhotos(job, cmd, lg, br)]);
    // ลำดับ message (U3): ใบเสนอราคาหน้า 1 -> หน้า 2 -> ใบรับรถ -> อัลบั้มรูปรถ · ลำดับบรรทัด ※ ตาม U2.5
    return { status: quote.status.concat(receipt.status, photos.status),
             messages: quote.messages.concat(receipt.messages, photos.messages),
             info: { quote: quote.result, receipt: receipt.result, photos: photos.result } };
  }

  async function prepareQuote(base, grand){
    const m1 = await meta(base + 'quote-1.jpg');
    if(!m1) return { status: ['※ ยังไม่ได้ปริ้นใบเสนอราคา'], messages: [], result: 'none' };
    const cm = customMeta(m1);
    const printId = str(cm.printId);
    const pages = Math.max(1, parseInt(cm.pages, 10) || 1);
    // เซ็นหน้า 1 + อ่าน metadata หน้า 2 พร้อมกัน (H1)
    const [u1, m2] = await Promise.all([sign(base + 'quote-1.jpg'), pages >= 2 ? meta(base + 'quote-2.jpg') : null]);
    if(!u1) return { status: ['※ ยังไม่ได้ปริ้นใบเสนอราคา'], messages: [], result: 'sign-failed' };
    const status = [], messages = [imageMsg(u1)];
    const printed = Number(cm.grandTotal);
    if(str(cm.grandTotal) !== '' && isFinite(printed) && isFinite(grand) && Math.abs(printed - grand) > 0.005){
      status.push('※ รูปใบเสนอราคาปริ้นไว้ ' + (fmtThaiDateTime(cm.printedAt) || '-') + '\nยอดตอนนี้ไม่ตรงกับในรูป ให้ยึดยอดในข้อความนี้');
    }
    let result = 'p1';
    if(pages >= 2){
      // ส่งหน้า 2 เฉพาะเมื่อ printId ตรงกับหน้า 1 (กันหน้าเก่าค้าง / อัปได้ครึ่งเดียว · C14)
      const u2 = m2 && printId && str(customMeta(m2).printId) === printId ? await sign(base + 'quote-2.jpg') : null;
      if(u2){
        messages.push(imageMsg(u2)); result = 'p2';
        if(pages > 2) status.push('※ ใบเสนอราคามี ' + pages + ' หน้า ส่ง 2 หน้าแรก ที่เหลือดูในแอพ');
      } else {
        status.push('※ ใบเสนอราคาส่งได้แค่หน้า 1 ที่เหลือดูในแอพ');
      }
    }
    return { status, messages, result };
  }

  async function prepareReceipt(base){
    const m = await meta(base + 'receipt.jpg');
    const u = m ? await sign(base + 'receipt.jpg') : null;
    if(!u) return { status: ['※ ยังไม่ได้ปริ้นใบรับรถ'], messages: [], result: 'none' };
    return { status: [], messages: [imageMsg(u)], result: 'ok' };
  }

  async function preparePhotos(job, cmd, lg, br){
    let rows;
    try {
      const s = await dbq(db.collection(colPath(br, 'jobPhotos')).where('jobId', '==', job.id).get());   // ไม่ orderBy (BR-2) เรียงเอง
      rows = s.docs.map(d => Object.assign({}, d.data() || {}, { __id: d.id }));
    } catch(e){
      log('photos-error', Object.assign({}, lg, { code: errCode(e) }));
      return { status: ['※ โหลดรูปรถไม่ได้ ลองพิมพ์ ' + cmd.typed + ' ใหม่'], messages: [], result: 'query-failed' };
    }
    const total = rows.length;
    if(!total) return { status: ['※ ใบนี้ไม่มีรูปรถ'], messages: [], result: 'none' };
    // ลำดับเดียวกับแกลเลอรี (createdAt น้อยไปมาก) · ใช้ path เท่านั้น ห้ามใช้ url ในเอกสาร (C18)
    rows.sort(byCreatedAt);
    const cand = rows.slice(0, MAX_PHOTO_ROWS_CHECKED).map(r => safePhotoPath(r.path, job.id, br));   // สาขาเดียวกับใบงานเท่านั้น (B7)
    const ok = await Promise.all(cand.map(p => p ? meta(p).then(m => !!m) : false));
    const good = cand.filter((p, i) => p && ok[i]);
    // เซ็นพร้อมกันทุกรูป (เดิมทีละรูป · H1) · Promise.all คืนผลตามลำดับ input ลำดับรูปจึงเหมือนเดิม
    const urls = (await Promise.all(good.slice(0, MAX_PHOTOS).map(p => sign(p)))).filter(Boolean);
    const unchecked = total - cand.length;
    const bad = (cand.length - good.length) + (Math.min(good.length, MAX_PHOTOS) - urls.length);
    if(!urls.length){
      return { status: ['※ รูปรถส่งไม่ได้ทั้ง ' + total + ' รูป (รูปเก่าหรือไฟล์หาย)'], messages: [], result: 'all-failed' };
    }
    const status = [];
    if(good.length + unchecked > MAX_PHOTOS) status.push('※ รูปรถ ' + urls.length + ' จาก ' + total + ' รูป ที่เหลือดูในแอพ');
    if(bad > 0) status.push('※ รูปรถส่งไม่ได้ ' + bad + ' รูป (รูปเก่าหรือไฟล์หาย)');
    const n = urls.length;
    // Flex: ไม่กำหนดสี (ตามธีม LINE) · ไม่มีข้อมูลลูกค้าใน uri / action / altText (S10 · U3)
    const bubbles = urls.map((u, i) => {
      const hero = { type: 'image', url: u, size: 'full', aspectRatio: '4:3', aspectMode: 'cover' };
      if(u.length <= MAX_FLEX_URI_LEN) hero.action = { type: 'uri', uri: u };
      return { type: 'bubble', size: 'kilo', hero,
        body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: 'รูป ' + (i + 1) + '/' + n, size: 'xs' }] } };
    });
    const flex = { type: 'flex', altText: 'รูปรถคิว ' + cmd.queue + ' (' + n + ' รูป)',
                   contents: { type: 'carousel', contents: bubbles } };
    return { status, messages: [flex], result: n + '/' + total };
  }

  // ---------------------------------------------------------- ความยาวข้อความ (C29)
  // เกิน 5000: ตัดรายการเสนอราคาช่วงท้าย ใส่บรรทัดบอกจำนวนที่ตัด เก็บบล็อกยอด บรรทัดปิด และบรรทัด ※ ไว้ครบ
  function fitText(main, status){
    const tail = status.length ? '\n\n' + status.join('\n') : '';
    if(main.length + tail.length <= MAX_TEXT_LEN) return main + tail;
    const lines = main.split('\n');
    const head = lines.indexOf('รายการเสนอราคา');
    if(head >= 0){
      let end = head + 1;
      while(end < lines.length && lines[end].indexOf('- ') === 0) end++;
      const items = lines.slice(head + 1, end), before = lines.slice(0, head + 1), after = lines.slice(end);
      for(let keep = items.length - 1; keep >= 0; keep--){
        const marker = '- ...อีก ' + (items.length - keep) + ' รายการ (รายการเต็มดูในแอพ)';
        const t = before.concat(items.slice(0, keep), [marker], after).join('\n');
        if(t.length + tail.length <= MAX_TEXT_LEN) return t + tail;
      }
    }
    return main.slice(0, Math.max(0, MAX_TEXT_LEN - tail.length - 1)) + '…' + tail;
  }

  // ---------------------------------------------------------- ตัว handler
  return async function lineWebhook(req, res){
    if(!req || req.method !== 'POST'){ sendStatus(res, 405); return; }
    const sig = headerOf(req, 'x-line-signature');
    if(typeof sig !== 'string' || !sig){ sendStatus(res, 401); return; }
    const raw = req.rawBody;
    if(!raw || !raw.length){ sendStatus(res, 400); return; }
    let secret = '';
    try { secret = deps.channelSecret(); } catch(e){ secret = ''; }
    if(!verifySignature(raw, sig, secret)){ log('bad-signature', {}); sendStatus(res, 401); return; }
    let body;
    try { body = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)); } catch(e){ sendStatus(res, 400); return; }
    const events = body && Array.isArray(body.events) ? body.events : null;
    if(!events){ sendStatus(res, 400); return; }
    // H1 (24 ต.ค. 2569): ทุก event ทำพร้อมกัน — เดิมทีละตัว สองคำสั่งที่ภาพช้าใช้ 2 x งบภาพ
    // เกิน timeout ของ function แล้วคำสั่งหลังเงียบหาย · กันซ้ำยังเป็น claimEvent() ต่อ event เหมือนเดิม
    const deadlineAt = nowMs() + eventsDeadlineMs;
    const work = Promise.allSettled(events.slice(0, 50).map(async ev => {
      try {
        if(!ev || typeof ev !== 'object') return;
        // ทิ้ง event ที่เก่ากว่า 5 นาที (หรือมาจากอนาคตเกิน 5 นาที) — กัน replay (S3 ค)
        const ts = Number(ev.timestamp), t = nowMs();
        if(!isFinite(ts) || t - ts > EVENT_MAX_AGE_MS || ts - t > EVENT_MAX_AGE_MS){ log('stale-event', {}); return; }
        if(ev.type === 'join'){
          if(!(await claimEvent(ev))) return;
          const r = await onJoin(ev, deadlineAt);
          if(r === 'retry'){
            // M5-d: บอกกลุ่มก่อน (reply token อายุสั้น) พร้อมคืน claim ให้ redelivery ทำใหม่ได้
            await Promise.all([
              reply(ev, [textMsg(T.joinFailed)], { gid: str((ev.source || {}).groupId), result: 'join-failed' }),
              releaseClaim(ev)
            ]);
          }
        } else if(ev.type === 'memberJoined' || ev.type === 'memberLeft'){
          await onMemberChange(ev, deadlineAt);
        } else if(ev.type === 'message'){
          await onMessage(ev, deadlineAt);
        }
      } catch(e){
        log('event-error', { code: errCode(e) });
      }
    }));
    // deadline รวม: ถึงเวลาแล้วตอบ 200 เลย (ไม่ควรเกิด เพราะทุกการอ่าน db มี timeout และภาพมีงบแล้ว)
    let dl = null;
    const late = await Promise.race([
      work.then(() => false),
      new Promise(r => { dl = setTimeout(() => r(true), Math.max(0, deadlineAt - nowMs())); if(dl && dl.unref) dl.unref(); })
    ]);
    if(dl) clearTimeout(dl);
    if(late) log('events-deadline', { events: Math.min(events.length, 50) });
    sendStatus(res, 200);
  };
}

module.exports = { createHandler, safePhotoPath, CLOSING, SIGNED_URL_TTL_MS, IMAGE_BUDGET_MS, DB_TIMEOUT_MS, EVENTS_DEADLINE_MS };
