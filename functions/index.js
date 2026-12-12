// LINE Bot ตอบคำสั่ง !<เลขคิว> ในกลุ่มร้าน (spec docs/specs/line-bot-queue-command.md) + lookupMyCar ของหน้า ?reception
// ตรรกะทั้งหมดอยู่ในไฟล์ .js ใต้ lib/ (เทสต์ได้โดยไม่ต้องติดตั้ง firebase-*) ไฟล์นี้แค่ต่อของจริงเข้าไป
// deploy เฉพาะ: firebase deploy --only functions:linebot:lookupMyCar (เจ้าของเป็นคนสั่งเอง)
//   ห้าม deploy ทั้ง codebase (--only functions:linebot / firebase deploy เปล่า ๆ) และห้ามใช้ --force
// บอท LINE ปิดอยู่ (27 ต.ค. 2569 · spec docs/specs/deploy-lookup-without-line-2026-10-27.md):
//   สวิตช์อยู่ใน linebot.config.json (ไฟล์ธรรมดา ไม่ใช่ secret) · ปิด = ไม่มี defineSecret ไม่มี lineWebhook
//   Firebase CLI จึงไม่ถาม LINE_CHANNEL_SECRET ตอน deploy lookupMyCar
// เปิดบอทวันหน้า: ทำตาม docs/specs/line-bot-install.md จนตั้ง secret ครบ -> แก้ linebot.config.json เป็น
//   { "lineBotEnabled": true } -> commit ด้วย publish.cmd -> deploy lineWebhook ตามขั้นในคู่มือ (ไม่ต้องแก้โค้ด)
//   firebase deploy --only functions:linebot:lineWebhook (เจ้าของเป็นคนสั่งเอง)
// บอทสรุปยอดอนุมัติเข้ากลุ่มผู้บริหาร (9 ธ.ค. 2569 · spec docs/specs/line-approval-total-bot.md + .backend.md + .security.md):
//   สวิตช์แยกใน approvalbot.config.json (ค่าที่ commit = ปิด · fail-closed) · อิสระจาก lineBotEnabled ทั้งสองทาง
//   ปิด = ไม่มี trigger / schedule / defineSecret ของบอทนี้ · ตรรกะทั้งหมดใน lib/approval*.js + lib/eveningSummary.js
//   เปิด: ทำตาม docs/specs/line-bot-install.md หัวข้อ "บอทสรุปยอดอนุมัติ" แล้ว deploy ทีละชื่อ (เจ้าของเป็นคนสั่งเอง):
//   firebase deploy --only functions:linebot:approvalJobRoot,functions:linebot:approvalJobBranch,functions:linebot:approvalFlush,functions:linebot:approvalEvening
'use strict';
const fs = require('fs');
const path = require('path');
const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createLookupMyCar } = require('./lib/lookupMyCar.js');
const { parseApprovalConfig } = require('./lib/approvalConfig.js');   // pure · ตัวอื่นของบอทยอด require เฉพาะตอนเปิด

initializeApp();

// อ่านสวิตช์จากไฟล์ที่ commit เท่านั้น (ไม่มีทาง override ผ่าน env) · ไฟล์ไม่มี / JSON เสีย / ค่าไม่ใช่ true เป๊ะ = ปิด
// ห้าม throw — discovery ของ Firebase CLI ต้องไม่ล้ม · ห้าม log เนื้อไฟล์
function lineBotConfig(){
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'linebot.config.json'), 'utf8'));
    return !!cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
  } catch(e){
    return {};
  }
}
const lineCfg = lineBotConfig();
function lineBotEnabled(){ return lineCfg.lineBotEnabled === true; }
// คำสั่ง !ยอด (10 ธ.ค. 2569 · spec docs/specs/line-total-command.md) — คีย์ totalCommandEnabled ในไฟล์เดียวกัน
//   ไม่มีคีย์ / ค่าไม่ใช่ true เป๊ะ = ปิด (ค่าที่ commit = ปิด) · ไม่มี secret เพิ่ม (ทุกกลุ่มที่ approved ใช้ได้ · เจ้าของตัดสิน)
//   เปิดได้ผลจริงเมื่อบอทสรุปยอดเปิดด้วย (approvalbot.config.json) ไม่งั้นตอบ "ยังไม่ได้เปิดบอทสรุปยอด"
//   แก้ approvalbot.config.json = deploy บอทยอดทั้ง 4 ตัว และ lineWebhook ด้วย (TB11 · รายชื่อสาขาต้องตรงกัน)

// สวิตช์บอทสรุปยอดอนุมัติ — แบบเดียวกับ lineBotEnabled(): path ตายตัว · ห้าม throw · ห้าม log เนื้อไฟล์
function approvalBotConfig(){
  try {
    return parseApprovalConfig(fs.readFileSync(path.join(__dirname, 'approvalbot.config.json'), 'utf8'));
  } catch(e){
    return parseApprovalConfig(undefined);
  }
}

// token ตัวเดียวกันของทั้งสองบอท — เปิดทั้งคู่ต้องเรียก defineSecret('LINE_CHANNEL_ACCESS_TOKEN') ครั้งเดียว
let accessTokenParam = null;
function accessTokenSecret(defineSecret){
  if(!accessTokenParam) accessTokenParam = defineSecret('LINE_CHANNEL_ACCESS_TOKEN');
  return accessTokenParam;
}

// คำนวณครั้งเดียวตอนโหลด ใช้ทั้ง lineWebhook (!ยอด) และบอทยอด (TB1: ต้องอยู่ก่อนบล็อก lineWebhook)
const approvalCfg = approvalBotConfig();

if(lineBotEnabled()){
  const { defineSecret } = require('firebase-functions/params');
  const { getStorage } = require('firebase-admin/storage');
  const { createHandler } = require('./lib/handler.js');
  const { createLineClient } = require('./lib/lineApi.js');

  // ค่าอยู่ใน Secret Manager (เจ้าของตั้งเองด้วย firebase functions:secrets:set) · ห้าม log ค่า
  const LINE_CHANNEL_SECRET = defineSecret('LINE_CHANNEL_SECRET');
  const LINE_CHANNEL_ACCESS_TOKEN = accessTokenSecret(defineSecret);   // = defineSecret('LINE_CHANNEL_ACCESS_TOKEN') ครั้งเดียว

  const handler = createHandler({
    db: getFirestore(),
    bucket: getStorage().bucket(),
    line: createLineClient(() => LINE_CHANNEL_ACCESS_TOKEN.value()),
    channelSecret: () => LINE_CHANNEL_SECRET.value(),
    now: () => new Date(),
    log: (msg, info) => logger.info(msg, info),
    totalCommandEnabled: lineCfg.totalCommandEnabled === true,
    monthCommandEnabled: lineCfg.monthCommandEnabled === true,       // !ยอดเดือน (line-bot-more-commands)
    pendingCommandEnabled: lineCfg.pendingCommandEnabled === true,   // !ค้าง
    approvalConfig: approvalCfg
  });

  exports.lineWebhook = onRequest({
    region: 'asia-southeast1',
    memory: '512MiB',
    cpu: 1,
    timeoutSeconds: 60,         // 24 ต.ค. 2569 (H1): handler ตัดเองที่ ~20 วิ · เผื่อไว้ให้ reply ออกทันเสมอ
    minInstances: 0,
    maxInstances: 2,
    concurrency: 10,
    serviceAccount: 'line-bot@power-group-gsms.iam.gserviceaccount.com',
    invoker: 'public',          // LINE เรียกโดยไม่มี Google auth — ความปลอดภัยมาจากการตรวจลายเซ็น
    secrets: [LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN]
  }, handler);

  // ดัชนีค้นทะเบียน/เบอร์ lineLookup/ ของคำสั่ง !ทะเบียน / !โทร (12 ธ.ค. 2569 · spec docs/specs/line-bot-branch-lookup.md ข้อ 7.2 / 11.4)
  //   ตรรกะทั้งหมดใน lib/lineLookup.js · เขียนแค่ lineLookup/ (client อ่าน/เขียนไม่ได้: firestore.rules ไม่มี match = catch-all deny)
  //   ไม่ใช้ secret · สาขาที่ทำดัชนี = ดอนเมือง (ราก) + approvalbot.config.json branches (ชุดเดียวกับที่ Bot ค้น)
  //   ต้อง deploy firestore.indexes.json ให้ "Enabled" ก่อน lineWebhook ตัวใหม่ (query jobs ต่อรถ/ลูกค้า + createdAt)
  //   deploy (เจ้าของสั่งเอง): firebase deploy --only functions:linebot:lineWebhook,functions:linebot:lineLookupVehicleRoot,
  //     functions:linebot:lineLookupCustomerRoot,functions:linebot:lineLookupVehicleBranch,functions:linebot:lineLookupCustomerBranch,
  //     functions:linebot:lineLookupBackfill
  //   backfill ครั้งแรก: Google Cloud Console -> Cloud Scheduler -> งานของ lineLookupBackfill -> Force run
  //     (ไม่มี HTTPS endpoint ใหม่ คนนอกเรียกไม่ได้) · รอบปกติวันที่ 1 ทุกเดือน 03:15 ไทย = ซ่อมดัชนีที่คลาด (idempotent · ไม่เปลี่ยน = เขียน 0)
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const LL = require('./lib/lineLookup.js');   // ใช้ผ่าน LL.x ตอนเรียกเท่านั้น
  const lookupDb = getFirestore();
  const lookupBranches = ['donmueang'].concat((approvalCfg.branches || []).filter(b => b !== 'donmueang'));
  const lookupOpts = { region: 'asia-southeast1', memory: '256MiB', cpu: 1, timeoutSeconds: 30, maxInstances: 3, concurrency: 40,
    retry: false, serviceAccount: 'line-bot@power-group-gsms.iam.gserviceaccount.com' };
  const sourceEvent = (branch, kind, id, event) => {
    const before = event.data && event.data.before, after = event.data && event.data.after;
    return { branch, kind, id, before: before && before.exists ? before.data() : null, after: after && after.exists ? after.data() : null };
  };
  // ราก = ดอนเมือง · branches/{branchId}/… = สาขานั้น (branchId 'donmueang' ใต้ branches/ ทิ้ง · สาขานอก config ทิ้ง)
  const onSource = (kind, idKey, fromBranch) => event => {
    const branch = fromBranch ? event.params.branchId : 'donmueang';
    if(fromBranch && branch === 'donmueang') return null;
    if(lookupBranches.indexOf(branch) < 0) return null;
    return LL.onSourceWritten(lookupDb, sourceEvent(branch, kind, event.params[idKey], event));
  };
  exports.lineLookupVehicleRoot = onDocumentWritten(Object.assign({ document: 'vehicles/{vehicleId}' }, lookupOpts), onSource('v', 'vehicleId', false));
  exports.lineLookupCustomerRoot = onDocumentWritten(Object.assign({ document: 'customers/{customerId}' }, lookupOpts), onSource('c', 'customerId', false));
  exports.lineLookupVehicleBranch = onDocumentWritten(Object.assign({ document: 'branches/{branchId}/vehicles/{vehicleId}' }, lookupOpts), onSource('v', 'vehicleId', true));
  exports.lineLookupCustomerBranch = onDocumentWritten(Object.assign({ document: 'branches/{branchId}/customers/{customerId}' }, lookupOpts), onSource('c', 'customerId', true));
  exports.lineLookupBackfill = onSchedule({ schedule: '15 3 1 * *', timeZone: 'Asia/Bangkok', region: 'asia-southeast1', memory: '512MiB', cpu: 1,
    timeoutSeconds: 540, maxInstances: 1, retryCount: 0, serviceAccount: 'line-bot@power-group-gsms.iam.gserviceaccount.com' }, async () => {
    const r = await LL.backfill(lookupDb, { branches: lookupBranches });
    logger.info('lineLookupBackfill', r);   // จำนวนเท่านั้น (ไม่มีทะเบียน/เบอร์/id)
  });
}

if(approvalCfg.enabled){
  const { defineSecret } = require('firebase-functions/params');
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { createApprovalBot } = require('./lib/approvalBot.js');
  const { createSummaryPusher } = require('./lib/approvalPusher.js');

  // ค่าอยู่ใน Secret Manager (เจ้าของตั้งเอง) · groupId ไม่อยู่ใน git เพราะ repo สาธารณะ (S-3) · ไม่มี LINE_CHANNEL_SECRET (S-6)
  const LINE_CHANNEL_ACCESS_TOKEN = accessTokenSecret(defineSecret);
  const LINE_APPROVAL_GROUP_ID = defineSecret('LINE_APPROVAL_GROUP_ID');
  const getGroupId = () => LINE_APPROVAL_GROUP_ID.value();

  const bot = createApprovalBot({
    db: getFirestore(),
    pusher: createSummaryPusher(() => LINE_CHANNEL_ACCESS_TOKEN.value(), getGroupId),
    config: approvalCfg,
    getGroupId,
    now: () => new Date(),
    log: (msg, info) => logger.info(msg, info)
  });

  // region ต้องเข้ากับ location ของ Firestore (trigger ผ่าน Eventarc) — เจ้าของตรวจใน Console ก่อน deploy (backend ข้อ 2.3)
  const common = {
    region: 'asia-southeast1',
    memory: '256MiB',
    cpu: 1,
    serviceAccount: 'line-approval-bot@power-group-gsms.iam.gserviceaccount.com',
    secrets: [LINE_CHANNEL_ACCESS_TOKEN, LINE_APPROVAL_GROUP_ID]
  };
  const triggerOpts = Object.assign({}, common, { timeoutSeconds: 30, maxInstances: 3, concurrency: 40, retry: false });
  const scheduleOpts = Object.assign({}, common, { timeZone: 'Asia/Bangkok', timeoutSeconds: 120, maxInstances: 1, retryCount: 0 });

  // event -> ข้อมูลที่ bot ใช้ · เรียกหลังเช็กสาขาแล้วเท่านั้น (สาขาที่ไม่เปิดไม่แตะ event.data · S-14)
  const toJobEvent = (branch, event) => {
    const before = event.data && event.data.before, after = event.data && event.data.after;
    const ut = (after && after.updateTime) || (before && before.updateTime);
    return {
      branch,
      jobId: event.params.jobId,
      before: before && before.exists ? before.data() : null,
      after: after && after.exists ? after.data() : null,
      updateTime: ut && typeof ut.toDate === 'function' ? ut.toDate().toISOString() : event.time
    };
  };

  // ดอนเมือง = jobs/ ที่ราก
  exports.approvalJobRoot = onDocumentWritten(Object.assign({ document: 'jobs/{jobId}' }, triggerOpts), event => {
    if(approvalCfg.branches.indexOf('donmueang') < 0) return null;
    return bot.onJobWritten(toJobEvent('donmueang', event));
  });
  // สาขาอื่น = branches/{branchId}/jobs · branchId 'donmueang' ใต้ branches/ ทิ้ง (กันนับซ้ำ)
  exports.approvalJobBranch = onDocumentWritten(Object.assign({ document: 'branches/{branchId}/jobs/{jobId}' }, triggerOpts), event => {
    const branch = event.params.branchId;
    if(branch === 'donmueang' || approvalCfg.branches.indexOf(branch) < 0) return null;
    return bot.onJobWritten(toJobEvent(branch, event));
  });
  // รอบส่ง MSG-A ทุก 5 นาที (ระยะรอบจริงคุมด้วย intervalMin) · intervalMin 0 = ส่งจาก trigger ทันที ไม่ต้องมีตัวนี้
  if(approvalCfg.intervalMin > 0){
    exports.approvalFlush = onSchedule(Object.assign({ schedule: '*/5 * * * *' }, scheduleOpts), () => bot.flush());
  }
  // สรุปเย็น 18:30 เวลาไทย
  exports.approvalEvening = onSchedule(Object.assign({ schedule: '30 18 * * *' }, scheduleOpts), () => bot.evening());
  // สรุปเช้า 08:30 + รถค้างเกิน staleDays (push เดียว · line-bot-more-commands) · export เฉพาะ morningPushEnabled === true
  // ปิดทีหลัง: เอา export ออกแล้ว deploy --only ไม่ลบตัวเก่า -> เจ้าของต้องสั่ง functions:delete approvalMorning เอง (MB7)
  if(approvalCfg.morningPushEnabled === true){
    exports.approvalMorning = onSchedule(Object.assign({ schedule: '30 8 * * *' }, scheduleOpts), () => bot.morning());
  }
}

// หน้า ?reception ค้นรถของลูกค้า (bugfix-sweep K3 ขั้นที่ 1 · 24 ต.ค. 2569) — ตรรกะใน lib/lookupMyCar.js
// ไม่ใช้ secret ของ LINE · ไม่บังคับ App Check (หน้าเว็บยังไม่ได้ลงทะเบียน — ถ้าบังคับจะตกไปทางเดิมทุกครั้ง)
// service account ของตัวเอง (27 ต.ค. 2569) ไม่พึ่ง line-bot@ ของบอท · ต้องมีบัญชีนี้ใน IAM ก่อน deploy (เจ้าของสร้างเอง)
// deploy เฉพาะตัวนี้: firebase deploy --only functions:linebot:lookupMyCar (เจ้าของเป็นคนสั่งเอง)
const lookupMyCar = createLookupMyCar({
  db: getFirestore(),
  now: () => new Date(),
  HttpsError,
  log: (msg, info) => logger.info(msg, info)
});
exports.lookupMyCar = onCall({
  region: 'asia-southeast1',
  memory: '256MiB',
  cpu: 1,
  timeoutSeconds: 15,
  minInstances: 0,
  maxInstances: 2,
  concurrency: 20,
  serviceAccount: 'lookup-my-car@power-group-gsms.iam.gserviceaccount.com'
}, lookupMyCar);
