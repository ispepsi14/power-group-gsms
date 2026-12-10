// บอทสรุปยอดอนุมัติ — ต่อ I/O ทั้งหมด (backend.md ข้อ 1.6 / 4 / 8 · spec ข้อ 12 · security S-1..S-22)
// createApprovalBot(deps) -> { onJobWritten, flush, evening, morning } · index.js แค่ห่อด้วย onDocumentWritten / onSchedule
//
// กติกาที่ไฟล์นี้ต้องรักษา (ห้ามถอด):
//  - การเขียนใบงานเกือบทั้งหมดจบที่ diffApproval แบบ 0 I/O (AC-10) · สาขานอกรายชื่อจบก่อนนั้นอีก (S-14)
//  - เขียน Firestore ได้เฉพาะ lineBotState/* และทุกเอกสารมี expireAt (S-7, S-8) · ห้ามเขียนใบงาน (BR-7)
//  - สมุดแก้แบบอ่านทั้งเอกสารใน transaction แล้ว set ทั้งก้อน · ห้าม field path `jobs.${jobId}` · ห้าม merge (security ข้อ 4)
//  - ทุกรอบส่ง: ธงโควตาเดือน -> lineGroups/{gid}.status === 'approved' -> เพดาน dailyPushCap -> mark sent -> push
//    (เช็กกลุ่มก่อน mark sent รายการจะได้ไม่หายทั้งที่ไม่ได้ส่ง · S-4, S-15, S-16)
//  - at-most-once: mark sent แล้ว push ล้ม = ไม่คืน (AC-30) · 429 -> ธง apprQuota_{YYYYMM} หยุดทั้งเดือน (AC-31)
//  - Firestore ล้ม / ช้าเกิน dbTimeoutMs -> ไม่ส่งข้อความที่ยอดไม่ครบ (AC-32)
//  - ไม่ throw ทุกกรณี (trigger / schedule ตั้งไม่ retry)
//  - MSG-A / MSG-B เป็นการ์ด Flex (line-flex-summary) · ตรวจด้วย approvalFlex.validateFlexMessage ก่อน push (FS2)
//    ไม่ผ่าน / throw / เกินเพดานหลังลดรายการ = ส่ง text เดิมแทน 1 ชุด · flex ได้ line-400 = push ซ้ำเป็น text 1 ครั้ง (FB6)
//  - log ช่องเดียว 'lineApproval' { step, branch?, jobId?, n?, cars?, ms?, code?, at?, gid4?, fmt?, why? }
//    ห้าม token / groupId เต็ม / เนื้อข้อความ / ทะเบียน / รุ่น / ยอดเงิน / ชื่อ / เบอร์ / err.message ดิบ (S-9)
'use strict';
const C = require('./approvalCore.js');
const D = require('./approvalDigest.js');
const V = require('./eveningSummary.js');
const { branchName } = require('./approvalConfig.js');
const F = require('./approvalFormat.js');
const X = require('./approvalFlex.js');
const XM = require('./approvalFlexMore.js');
const MS = require('./morningSummary.js');

const JOB_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const GROUP_ID_RE = /^C[0-9a-f]{32}$/;
const DB_TIMEOUT_MS = 5000;
const DAY_MS = 86400000;
const CARS_PER_SECTION = 5;                   // UX U3 / U4: อ่านรถเฉพาะที่จะแสดง (U8)
const EVENING_MAX_ROWS = 2000;                // กันหมดเวลา (backend ข้อ 6.1)
const CARRY_STATUSES = ['quoted', 'received', 'inspecting'];
const JOB_CAR_FIELDS = ['queueNo', 'jobNumber', 'vehicleId'];
const VEHICLE_FIELDS = ['plate', 'brand', 'model'];
// ขั้นลดขนาดการ์ดก่อนตกไป text (FB5): รถ 5 -> 3 -> 0 · ทะเบียนรถเคลม 5 -> 0
const DIGEST_STEPS = [{ list: 5, plates: 5 }, { list: 3, plates: 5 }, { list: 0, plates: 5 }, { list: 0, plates: 0 }];
const EVENING_STEPS = DIGEST_STEPS;
// สรุปเช้ากินเพดานรายวันได้ถึง dailyPushCap − ค่านี้ (ช่องท้ายเก็บไว้ให้ MSG-A · MS-S6) · MSG-B (evening) ไม่ใช้เพดานนี้
const MORNING_CAP_RESERVE = 5;

function errCode(e){
  const c = e && e.code;
  return (typeof c === 'number' || typeof c === 'string') ? String(c).slice(0, 40) : 'error';
}
function isAlreadyExists(e){
  const c = e && e.code;
  return c === 6 || c === '6' || c === 'already-exists' || c === 'ALREADY_EXISTS';
}
// Promise ที่ไม่จบใน ms -> reject code 'deadline-exceeded' (แบบ withTimeout ของ handler.js)
function withTimeout(p, ms){
  let timer = null;
  const t = new Promise((_, rej) => {
    timer = setTimeout(() => { const e = new Error('timeout'); e.code = 'deadline-exceeded'; rej(e); }, ms);
    if(timer && timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve(p), t]).finally(() => { if(timer) clearTimeout(timer); });
}
// 00:00 ไทยของวันถัดไป + 2 วัน (≤ 3 วันนับจากต้นวัน · S-8)
function dayExpire(dayKey){ return new Date(Date.parse(dayKey + 'T00:00:00+07:00') + 3 * DAY_MS); }
// สิ้นเดือนไทย + 1 วัน (ธงโควตา)
function monthExpire(mid){
  const y = Number(mid.slice(0, 4)), m = Number(mid.slice(4, 6));
  const nextMonth = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  return new Date(Date.parse(nextMonth + 'T00:00:00+07:00') + DAY_MS);
}

function createApprovalBot(deps){
  deps = deps || {};
  const config = deps.config;
  if(!config || config.enabled !== true || !Array.isArray(config.branches)) throw new Error('approval bot: config not enabled');
  const S = deps.shared || require('../shared/lineSummary.js');
  ['jobBestPrice', 'jobHasPricedLines', 'fmtMoney'].forEach(k => {
    if(!S || typeof S[k] !== 'function') throw new Error('approval bot: shared missing ' + k);
  });
  const { db, pusher, getGroupId, now } = deps;
  if(!db || !pusher || typeof pusher.push !== 'function' || typeof getGroupId !== 'function' || typeof now !== 'function'){
    throw new Error('approval bot: missing deps');
  }
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const dbTimeoutMs = deps.dbTimeoutMs > 0 ? deps.dbTimeoutMs : DB_TIMEOUT_MS;
  const branches = config.branches.slice();

  const L = (step, info) => { try { log('lineApproval', Object.assign({ step }, info || {})); } catch(e){} };
  const dbq = p => withTimeout(p, dbTimeoutMs);   // ห่อทุกการเรียก Firestore
  const stateRef = id => db.collection('lineBotState').doc(id);
  const branchCol = (b, c) => b === 'donmueang' ? db.collection(c) : db.collection('branches').doc(b).collection(c);
  const ledgerId = (b, day) => 'apprDay_' + b + '_' + C.dayId(day);
  const groupId = () => { try { return String(getGroupId() || '').trim(); } catch(e){ return ''; } };
  const gid4 = () => groupId().slice(-4);

  // ---------------------------------------------------------------- ต่อ 1 การเขียนใบงาน
  async function onJobWritten(ev){
    try {
      ev = ev || {};
      const branch = ev.branch, jobId = ev.jobId;
      if(typeof branch !== 'string' || branches.indexOf(branch) < 0) return { result: 'not-enabled' };
      const n = now();
      const d = C.diffApproval(ev.before || null, ev.after || null, n, S);
      if(!d) return { result: 'no-change' };
      if(typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) return { result: 'bad-job-id' };

      const nIso = n.toISOString();
      const src = typeof ev.updateTime === 'string' && ev.updateTime ? ev.updateTime : nIso;
      const ref = stateRef(ledgerId(branch, d.day));
      let r;
      try {
        r = await dbq(db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          const cur = snap.exists ? snap.data() : D.emptyLedger(branch, d.day);
          const x = D.applyEntry(cur, jobId, d.entry, src, nIso);
          if(x.changed) tx.set(ref, Object.assign({}, x.ledger, { kind: 'apprDay', branch, day: d.day, updatedAt: nIso, expireAt: dayExpire(d.day) }));
          return { changed: x.changed, full: !!x.full };
        }));
      } catch(e){
        L('db-error', { branch, jobId, code: errCode(e), at: 'ledger' });
        return { result: 'db-error' };
      }
      if(r.full){ L('ledger-full', { branch, jobId }); return { result: 'ledger-full' }; }
      if(!r.changed) return { result: 'ledger-same' };
      L('ledger-updated', { branch, jobId });
      if(config.intervalMin === 0){
        const s = await sendDigest([branch]);
        return { result: s.result };
      }
      return { result: 'ledger-updated' };
    } catch(e){
      L('error', { code: errCode(e), at: 'job' });
      return { result: 'error' };
    }
  }

  // ---------------------------------------------------------------- ด่านก่อนส่ง: โควตาเดือน + กลุ่มต้องอนุมัติ (S-4, AC-25, AC-31)
  async function gate(n){
    try {
      const q = await dbq(stateRef('apprQuota_' + C.monthId(n)).get());
      if(q.exists){ L('quota-full', {}); return 'quota-full'; }
    } catch(e){
      L('db-error', { code: errCode(e), at: 'quota' });
      return 'db-error';
    }
    const gid = groupId();
    if(!GROUP_ID_RE.test(gid)){ L('group-not-approved', { code: 'bad-group-id' }); return 'group-not-approved'; }
    try {
      const g = await dbq(db.collection('lineGroups').doc(gid).get());
      if(!g.exists || (g.data() || {}).status !== 'approved'){ L('group-not-approved', { gid4: gid4() }); return 'group-not-approved'; }
    } catch(e){
      L('group-not-approved', { code: errCode(e), gid4: gid4() });
      return 'group-not-approved';
    }
    return null;
  }

  // ---------------------------------------------------------------- อ่านทะเบียน/รุ่นเฉพาะคันที่จะแสดง (F-8 · U8)
  // rows: [{ jobId?, vehicleId?, queueNo?, jobNumber?, amt, kind, bad, inDay? }] · readJobs = ต้องอ่านใบงานก่อน (MSG-A)
  // อ่านล้ม = ใช้ "คิว {q}" / "ไม่ระบุทะเบียน" แทน ไม่ยกเลิกการส่ง
  async function readCars(branch, rows, readJobs){
    const cars = rows.map(p => {
      const c = { plate: '', queueNo: p.queueNo || '', jobNumber: p.jobNumber || '', brand: '', model: '', amt: p.amt, kind: p.kind, bad: p.bad };
      if(p.inDay !== undefined) c.inDay = p.inDay;
      return c;
    });
    const vids = rows.map(p => p.vehicleId || '');
    try {
      if(readJobs && rows.length){
        const js = await dbq(db.getAll(...rows.map(p => branchCol(branch, 'jobs').doc(p.jobId)), { fieldMask: JOB_CAR_FIELDS }));
        js.forEach((s, i) => {
          const d = (s && s.exists && s.data()) || {};
          cars[i].queueNo = d.queueNo || '';
          cars[i].jobNumber = d.jobNumber || '';
          vids[i] = typeof d.vehicleId === 'string' && JOB_ID_RE.test(d.vehicleId) ? d.vehicleId : '';
        });
      }
      const idx = [];
      vids.forEach((v, i) => { if(typeof v === 'string' && JOB_ID_RE.test(v)) idx.push(i); });
      if(idx.length){
        const vs = await dbq(db.getAll(...idx.map(i => branchCol(branch, 'vehicles').doc(vids[i])), { fieldMask: VEHICLE_FIELDS }));
        vs.forEach((s, k) => {
          const v = (s && s.exists && s.data()) || {};
          const c = cars[idx[k]];
          c.plate = v.plate || ''; c.brand = v.brand || ''; c.model = v.model || '';
        });
      }
    } catch(e){
      L('cars-error', { branch, code: errCode(e) });
    }
    return cars;
  }

  // ---------------------------------------------------------------- การ์ด Flex หรือ text (line-flex-summary FS2 / FB5 / LF9 / LF10)
  // steps = ตัวประกอบการ์ดทีละขั้น (เต็ม -> ลดรายการ) · ตรวจด้วยตัวตรวจเดียวกับ pusher ก่อนเรียก push
  // ไม่ผ่าน / throw / เกินเพดาน = ส่ง text เดิม 1 ชุด (ห้ามส่งทั้งสองแบบ) · รอบนี้ไม่หาย
  // -> { messages, fmt: 'flex'|'text', why?, text }
  function chooseMessages(steps, textMsgs){
    const p = X.pickFlex(steps, X.validateFlexMessage);
    if(p.message) return { messages: [p.message], fmt: 'flex', text: textMsgs };
    return { messages: textMsgs, fmt: 'text', why: p.why, text: textMsgs };
  }

  // ---------------------------------------------------------------- ผลของ push (ข้อ 8.1)
  // flex ที่ LINE ไม่ได้ส่ง (line-400 / ตัวส่งปฏิเสธก่อน fetch) -> push ซ้ำ 1 ครั้งเป็น text (FB6 · retry key ใหม่ · cap ไม่นับเพิ่ม)
  // 429 / error อื่น = ไม่ส่งซ้ำ (at-most-once เดิม)
  async function pushMessages(pick, n, sentBranches, nCars, t0){
    let fmt = pick.fmt, retried = null;
    try {
      try { await pusher.push(pick.messages); }
      catch(e){
        const c = errCode(e);
        if(fmt !== 'flex' || (c !== 'line-400' && c !== 'line-bad-message')) throw e;
        fmt = 'text'; retried = c;
        await pusher.push(pick.text);
      }
      const info = { n: sentBranches.length, cars: nCars, ms: Date.now() - t0, gid4: gid4(), fmt };
      if(retried) info.code = retried;
      else if(fmt === 'text' && pick.why) info.why = pick.why;
      L('sent', info);
      return { result: 'sent', branches: sentBranches };
    } catch(e){
      const code = errCode(e);
      if(code === 'line-429'){
        const mid = C.monthId(n);
        try { await dbq(stateRef('apprQuota_' + mid).create({ at: n.toISOString(), expireAt: monthExpire(mid) })); }
        catch(x){ if(!isAlreadyExists(x)) L('db-error', { code: errCode(x), at: 'quota-flag' }); }
        L('quota-full', { code, fmt });
        return { result: 'quota-full', branches: [] };
      }
      L('push-error', { code, fmt });
      return { result: 'push-error', branches: [] };
    }
  }

  // ---------------------------------------------------------------- ทะเบียนรถเคลม (ใบอนุมัติยอด 0) ≤ 5 คันต่อสาขา
  // known = รถที่อ่านแล้วในรอบนี้ { jobId: car } (ไม่อ่านซ้ำ) · อ่านด้วย fieldMask เดิมของ readCars (FS5)
  async function claimPlates(branch, ids, known){
    if(!ids || !ids.length) return null;
    const head = ids.slice(0, X.PLATES_MAX);
    const miss = head.filter(id => !(known && known[id]));
    const got = {};
    if(miss.length){
      const cars = await readCars(branch, miss.map(id => ({ jobId: id, amt: 0, kind: 'n', bad: false })), true);
      miss.forEach((id, i) => { got[id] = cars[i]; });
    }
    return { list: head.map(id => F.fmtCar((known && known[id]) || got[id])), more: ids.length - head.length };
  }

  // ---------------------------------------------------------------- Σ ยอดวันนี้ทุกสาขาในค่าตั้ง (การ์ด A "รวมทุกสาขาวันนี้" · 4.4 / FB9)
  // สาขาที่ส่งรอบนี้ใช้ totals จาก transaction · สาขาอื่นอ่านสมุดแบบ get ธรรมดา (ห้ามเขียน / markSent)
  // อ่านล้ม = null ("อ่านยอดไม่ได้") ไม่ยกเลิกการส่ง เพราะ mark ไปแล้ว · ไม่ throw
  async function allBranchTotals(day, picked){
    const others = branches.filter(b => !picked.some(p => p.b === b));
    let snaps;
    try { snaps = await dbq(Promise.all(others.map(b => stateRef(ledgerId(b, day)).get()))); }
    catch(e){ L('db-error', { code: errCode(e), at: 'all' }); return null; }
    let total = 0, count = 0;
    picked.forEach(p => { total += p.totals.total; count += p.totals.count; });
    snaps.forEach(s => { const t = D.ledgerTotals(s && s.exists ? s.data() : null); total += t.total; count += t.count; });
    return { total: Math.round(total * 100) / 100, count };
  }

  // ---------------------------------------------------------------- MSG-A ของสาขาที่ครบรอบ (รวมเป็น push เดียว)
  async function sendDigest(list){
    const t0 = Date.now();
    const n = now(), day = C.thaiDayKey(n), nIso = n.toISOString();
    let snaps;
    try { snaps = await dbq(Promise.all(list.map(b => stateRef(ledgerId(b, day)).get()))); }
    catch(e){ L('db-error', { code: errCode(e), at: 'read' }); return { result: 'db-error', branches: [] }; }
    const due = list.filter((b, i) => snaps[i].exists && D.isDue(snaps[i].data(), n, config.intervalMin));
    if(!due.length) return { result: 'nothing-due', branches: [] };

    const g = await gate(n);
    if(g) return { result: g, branches: [] };

    const capRef = stateRef('apprCap_' + C.dayId(day));
    let capOk;
    try {
      capOk = await dbq(db.runTransaction(async tx => {
        const s = await tx.get(capRef);
        const used = s.exists ? (Number((s.data() || {}).n) || 0) : 0;
        if(used >= config.dailyPushCap) return false;
        tx.set(capRef, { n: used + 1, expireAt: dayExpire(day) });
        return true;
      }));
    } catch(e){ L('db-error', { code: errCode(e), at: 'cap' }); return { result: 'db-error', branches: [] }; }
    if(!capOk){ L('cap', { n: config.dailyPushCap }); return { result: 'cap', branches: [] }; }

    const picked = [];
    try {
      for(const b of due){
        const ref = stateRef(ledgerId(b, day));
        const got = await dbq(db.runTransaction(async tx => {
          const s = await tx.get(ref);
          if(!s.exists) return null;
          const led = s.data();
          if(!D.isDue(led, n, config.intervalMin)) return null;
          const t = D.ledgerTotals(led);
          if(!t.pending.length) return null;
          tx.set(ref, Object.assign(D.markSent(led, t.pending.map(p => p.jobId), nIso), { updatedAt: nIso, expireAt: dayExpire(day) }));
          return { totals: t, claims: D.claimJobIds(led) };
        }));
        if(got) picked.push({ b, totals: got.totals, claims: got.claims });
      }
    } catch(e){ L('db-error', { code: errCode(e), at: 'mark' }); return { result: 'db-error', branches: [] }; }
    if(!picked.length) return { result: 'nothing-left', branches: [] };

    const all = await allBranchTotals(day, picked);
    const texts = [], sections = [];
    let nCars = 0;
    for(const { b, totals, claims } of picked){
      const rows = totals.pending.slice(0, CARS_PER_SECTION);
      const shown = await readCars(b, rows.map(p => ({ jobId: p.jobId, amt: p.amt, kind: p.kind, bad: p.bad })), true);
      const known = {};
      rows.forEach((p, i) => { known[p.jobId] = shown[i]; });
      nCars += totals.pending.length;
      const sec = { b, branchName: branchName(b), now: n, totals, cars: shown, more: totals.pending.length - shown.length, all,
        claimPlates: await claimPlates(b, claims, known) };
      sections.push(sec);
      texts.push(D.buildDigestText(sec, S));
    }
    const steps = DIGEST_STEPS.map(k => () => X.buildDigestFlex({ now: n, sections, all, listMax: k.list, plateMax: k.plates }, S));
    return pushMessages(chooseMessages(steps, D.packTexts(texts)), n, picked.map(p => p.b), nCars, t0);
  }

  async function flush(){
    try { return await sendDigest(branches); }
    catch(e){ L('error', { code: errCode(e), at: 'flush' }); return { result: 'error', branches: [] }; }
  }

  // ---------------------------------------------------------------- MSG-B 18:30 (1 ข้อความรวมทุกสาขา · จองกลุ่ม × วัน)
  async function evening(){
    try {
      const t0 = Date.now();
      const n = now(), day = C.thaiDayKey(n), nIso = n.toISOString();
      try { await dbq(stateRef('apprEve_' + C.dayId(day)).create({ at: nIso, expireAt: dayExpire(day) })); }
      catch(e){
        if(isAlreadyExists(e)) return { result: 'duplicate' };
        L('db-error', { code: errCode(e), at: 'claim' });   // ไม่ส่งดีกว่าส่งซ้ำ
        return { result: 'db-error' };
      }
      const g = await gate(n);
      if(g) return { result: g };

      let secs;
      try {
        secs = await Promise.all(branches.map(async b => {
          const q = await dbq(branchCol(b, 'jobs').where('status', 'in', CARRY_STATUSES).select(...V.EVENING_FIELDS).get());
          let docs = q.docs || [];
          if(docs.length > EVENING_MAX_ROWS){ L('carry-truncated', { branch: b, n: docs.length }); docs = docs.slice(0, EVENING_MAX_ROWS); }
          const carry = V.carryOver(docs.map(d => Object.assign({ id: d.id }, d.data())), day, S);
          const ref = stateRef(ledgerId(b, day));
          const approved = await dbq(db.runTransaction(async tx => {
            const s = await tx.get(ref);
            if(!s.exists) return { t: D.ledgerTotals(D.emptyLedger(b, day)), claims: [] };
            const led = s.data();
            const t = D.ledgerTotals(led);
            // pending ทั้งหมดถือว่าแจ้งแล้วในสรุปเย็น (กัน MSG-A หลงมาหลัง 18:30)
            if(t.pending.length) tx.set(ref, Object.assign(D.markSent(led, t.pending.map(p => p.jobId), nIso), { updatedAt: nIso, expireAt: dayExpire(day) }));
            return { t, claims: D.claimJobIds(led) };
          }));
          return { b, carry, approved: approved.t, claims: approved.claims };
        }));
      } catch(e){
        L('db-error', { code: errCode(e), at: 'evening' });   // สาขาใดล้ม = ไม่ส่งทั้งข้อความ (AC-32)
        return { result: 'db-error' };
      }

      const sections = [];
      for(const s of secs){
        const shown = await readCars(s.b, s.carry.quoted.cars.slice(0, CARS_PER_SECTION).map(c => ({
          vehicleId: c.vehicleId, queueNo: c.queueNo, jobNumber: c.jobNumber, amt: c.amt, kind: c.kind, bad: c.bad, inDay: c.inDay })), false);
        sections.push({ b: s.b, branchName: branchName(s.b), approved: s.approved, carry: s.carry, cars: shown,
          claimPlates: await claimPlates(s.b, s.claims, null) });
      }
      const text = V.buildEveningText({ now: n, sections }, S);
      const steps = EVENING_STEPS.map(k => () => X.buildEveningFlex({ now: n, sections, listMax: k.list, plateMax: k.plates }, S));
      const r = await pushMessages(chooseMessages(steps, [{ type: 'text', text }]), n, branches, 0, t0);
      return { result: r.result };
    } catch(e){
      L('error', { code: errCode(e), at: 'evening' });
      return { result: 'error' };
    }
  }

  // ---------------------------------------------------------------- สรุปเช้า 08:30 + รถค้างเกิน staleDays (line-bot-more-commands F4/F2 · MB6)
  // ลำดับ (ต่างจาก evening โดยเจตนา): gate (ธงเดือน + กลุ่ม) -> create apprMorn_<day> (กันซ้ำ) -> อ่าน -> ไม่มีข้อมูล = ไม่ส่ง
  //   -> cap tx (เว้น MORNING_CAP_RESERVE ช่องท้ายไว้ให้ MSG-A ของวัน · MS-S6) -> ประกอบ -> push 1 ครั้ง (429 = ธงเดือนตัวเดิม)
  // ธงมี = ไม่สร้างเอกสารกันซ้ำ · create ก่อน cap = 2 instance ไม่กิน cap 2 ครั้ง (QP1 / QP5)
  async function morning(){
    try {
      if(config.morningPushEnabled !== true) return { result: 'not-enabled' };
      const t0 = Date.now();
      const n = now(), day = C.thaiDayKey(n), nIso = n.toISOString();
      const g = await gate(n);
      if(g) return { result: g };
      try { await dbq(stateRef('apprMorn_' + C.dayId(day)).create({ at: nIso, expireAt: dayExpire(day) })); }
      catch(e){
        if(isAlreadyExists(e)) return { result: 'duplicate' };
        L('db-error', { code: errCode(e), at: 'morning-claim' });
        return { result: 'db-error' };
      }
      const staleDays = Number.isInteger(config.staleDays) && config.staleDays >= 1 ? config.staleDays : 3;
      let secs;
      try { secs = await Promise.all(branches.map(b => MS.readMorningBranch(dbq, branchCol, b, day, staleDays))); }
      catch(e){ L('db-error', { code: errCode(e), at: 'morning' }); return { result: 'db-error' }; }
      if(!secs.some(MS.hasData)){ L('nothing', { n: branches.length }); return { result: 'nothing' }; }
      secs.forEach(s => { if(s.truncated) L('carry-truncated', { branch: s.b }); });

      const capRef = stateRef('apprCap_' + C.dayId(day));
      const capMax = Math.max(1, config.dailyPushCap - MORNING_CAP_RESERVE);
      let capOk;
      try {
        capOk = await dbq(db.runTransaction(async tx => {
          const s = await tx.get(capRef);
          const used = s.exists ? (Number((s.data() || {}).n) || 0) : 0;
          if(used >= capMax) return false;
          tx.set(capRef, { n: used + 1, expireAt: dayExpire(day) });
          return true;
        }));
      } catch(e){ L('db-error', { code: errCode(e), at: 'cap' }); return { result: 'db-error' }; }
      if(!capOk){ L('cap', { n: config.dailyPushCap }); return { result: 'cap' }; }

      const asCar = j => ({ vehicleId: j.vehicleId, queueNo: j.queueNo, jobNumber: j.jobNumber, amt: 0, kind: 'n', bad: false });
      let nCars = 0;
      for(const s of secs){
        s.apptCars = await readCars(s.b, s.appts.slice(0, CARS_PER_SECTION).map(asCar), false);
        s.staleCars = await readCars(s.b, s.stale.slice(0, CARS_PER_SECTION).map(asCar), false);
        nCars += s.stale.length;
      }
      const o = { now: n, today: day, staleDays, sections: secs };
      const pick = chooseMessages([() => XM.buildMorningFlex(o, S)], [{ type: 'text', text: MS.morningText(o) }]);
      const r = await pushMessages(pick, n, branches, nCars, t0);
      return { result: r.result };
    } catch(e){
      L('error', { code: errCode(e), at: 'morning' });
      return { result: 'error' };
    }
  }

  return { onJobWritten, flush, evening, morning };
}

module.exports = { createApprovalBot };
