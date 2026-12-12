// ดัชนีค้นทะเบียน/เบอร์ของ LINE Bot (spec docs/specs/line-bot-branch-lookup.md ข้อ 5.2, 5.3, 7.2, 11.4 · AC D1–D5, S12, S13)
// collection lineLookup/ (ราก) — Cloud Function เขียนเท่านั้น · firestore.rules ไม่มี match = catch-all ปิด client ทั้งหมด
//
// กติกา (ห้ามถอด):
//  - id ตายตัว {branch}__v__{vehicleId} / {branch}__c__{customerId} -> รันซ้ำไม่สร้างเอกสารซ้ำ
//  - เอกสารรถ { branch, kind:'v', vehicleId, customerId, plateKey, plateNum, updatedAt } · ลูกค้า { branch, kind:'c', customerId, phoneKeys, updatedAt }
//    + ฟิลด์ค้น branchPlate / branchPlateNum ('{branch}|{คีย์}') และ branchPhones (['{branch}|{เบอร์}']) ให้ Bot query ด้วยฟิลด์เดียว
//    (== / array-contains บน single-field index อัตโนมัติ ไม่ต้องมี composite index ของ lineLookup · spec 7.3 ทางเลือกรวมฟิลด์)
//    ไม่มีชื่อ ไม่มียี่ห้อ ไม่มีฟิลด์อื่นจากต้นทาง · ค่าเก็บเป็นข้อความธรรมดา (client อ่านไม่ได้)
//  - เขียนเฉพาะเมื่อค่าเปลี่ยน (เทียบทุกฟิลด์ยกเว้น updatedAt) · ต้นทางถูกลบ / แปลงไม่ได้ = ลบเอกสาร
//  - อ่านต้นทางอย่างเดียว ไม่เขียน vehicles / customers (flushState ของแอพเขียนทั้งก้อน · ข้อ 7.2)
//  - log ได้แค่จำนวน ห้ามทะเบียน เบอร์ ชื่อ id
//  - pure + db ที่ส่งเข้ามา (Admin SDK) · ไม่ require firebase-* (เทสต์ได้ด้วยของปลอม)
'use strict';
const { plateKeyOf, phoneKeyOf, toArabic } = require('./command.js');

const COL = 'lineLookup';
const BRANCH_RE = /^[a-z0-9]{1,40}$/;
const SRC_ID_RE = /^[^/]{1,700}$/;
const BATCH_MAX = 400;

const colOf = (b, c) => b === 'donmueang' ? c : 'branches/' + b + '/' + c;
const docIdOf = (branch, kind, id) => branch + '__' + kind + '__' + id;

// หลายเบอร์ในช่องเดียว (PM ข้อ 4): ตัวแบ่ง = อักขระที่ไม่ใช่ตัวเลข/เว้นวรรค/-/+/()/. (เช่น / , ; หรือคำไทย)
//   ในแต่ละท่อน: ทั้งท่อนเป็นเบอร์เดียวได้ = ใช้เลย · ไม่ได้ = ไล่ต่อทีละกลุ่มตัวเลขจนครบ 1 เบอร์ (เบอร์ติดกันคั่นด้วยเว้นวรรค)
//   ผล = 0 + 8–9 หลัก ไม่ซ้ำ ตามลำดับที่พบ
function phoneKeysOf(raw){
  const out = [];
  const add = k => { if(k && out.indexOf(k) < 0) out.push(k); };
  const s = toArabic(String(raw == null ? '' : raw));
  s.split(/[^0-9\s\-+().]+/).forEach(chunk => {
    const whole = phoneKeyOf(chunk);
    if(whole){ add(whole); return; }
    let acc = '';
    chunk.split(/[^0-9]+/).filter(Boolean).forEach(tok => {
      const cand = acc + tok;
      const tooLong = cand.length > 11 || (cand.length > 10 && cand.indexOf('66') !== 0);
      if(tooLong){ add(phoneKeyOf(acc)); acc = tok; } else acc = cand;
      if(phoneKeyOf(acc) && acc.length >= 10 && !(acc.indexOf('66') === 0 && acc.length < 11)){ add(phoneKeyOf(acc)); acc = ''; }
    });
    add(phoneKeyOf(acc));
  });
  return out;
}

// เอกสารดัชนีที่ "ควรมี" ของต้นทางหนึ่งตัว · null = ไม่ควรมีเอกสาร (แปลงไม่ได้ / ไม่มีเบอร์ / ค่าเสีย)
function lookupDocFor(branch, kind, id, data){
  if(typeof branch !== 'string' || !BRANCH_RE.test(branch)) return null;
  if(typeof id !== 'string' || !SRC_ID_RE.test(id) || !data || typeof data !== 'object') return null;
  if(kind === 'v'){
    const k = plateKeyOf(data.plate);
    if(!k) return null;
    const cid = typeof data.customerId === 'string' ? data.customerId : '';
    return { id: docIdOf(branch, 'v', id), data: { branch, kind: 'v', vehicleId: id, customerId: cid, plateKey: k.plateKey, plateNum: k.plateNum,
      branchPlate: branch + '|' + k.plateKey, branchPlateNum: branch + '|' + k.plateNum } };
  }
  if(kind === 'c'){
    const p = phoneKeysOf(data.phone);
    if(!p.length) return null;
    return { id: docIdOf(branch, 'c', id), data: { branch, kind: 'c', customerId: id, phoneKeys: p, branchPhones: p.map(x => branch + '|' + x) } };
  }
  return null;
}

// เทียบค่าแบบไม่สนลำดับคีย์และ updatedAt
function sig(d){
  if(!d) return '';
  const o = {};
  Object.keys(d).filter(k => k !== 'updatedAt').sort().forEach(k => { o[k] = d[k]; });
  return JSON.stringify(o);
}
const isoNow = now => (typeof now === 'function' ? now() : new Date()).toISOString();

// trigger onDocumentWritten ของ vehicles / customers (ราก = donmueang · branches/{b}/…)
// { branch, kind 'v'|'c', id, before, after } · ค่าที่ใช้ค้นไม่เปลี่ยน = ไม่อ่าน ไม่เขียน (D3)
async function onSourceWritten(db, ev, opts){
  const o = ev || {};
  if(typeof o.branch !== 'string' || !BRANCH_RE.test(o.branch) || (o.kind !== 'v' && o.kind !== 'c')) return { result: 'skip' };
  if(typeof o.id !== 'string' || !SRC_ID_RE.test(o.id)) return { result: 'skip' };
  const want = o.after ? lookupDocFor(o.branch, o.kind, o.id, o.after) : null;
  if(o.before && o.after){
    const was = lookupDocFor(o.branch, o.kind, o.id, o.before);
    if(sig(was && was.data) === sig(want && want.data)) return { result: 'unchanged' };
  }
  const ref = db.collection(COL).doc(docIdOf(o.branch, o.kind, o.id));
  const snap = await ref.get();
  const cur = snap && snap.exists ? (snap.data() || {}) : null;
  if(!want){
    if(!cur) return { result: 'none' };
    await ref.delete();
    return { result: 'deleted' };
  }
  if(cur && sig(cur) === sig(want.data)) return { result: 'same' };
  await ref.set(Object.assign({}, want.data, { updatedAt: isoNow(opts && opts.now) }));
  return { result: 'written' };
}

// สร้างดัชนีใหม่ทั้งหมดของสาขาที่ส่งมา (idempotent · S12/S13)
//   อ่าน vehicles / customers ของสาขา (select เฉพาะฟิลด์ที่ใช้) + lineLookup ของสาขา -> เขียนเฉพาะที่ต่าง · ลบที่ต้นทางไม่มีแล้ว
//   ล้มกลางทาง = throw · รันใหม่ได้ผลเท่ารอบเดียว (ทุกการเขียนเป็น set/delete ของ id ตายตัว)
async function backfill(db, opts){
  const o = opts || {};
  const branches = Array.isArray(o.branches) ? o.branches.filter(b => typeof b === 'string' && BRANCH_RE.test(b)) : [];
  const stamp = isoNow(o.now);
  const res = { branches: branches.length, vehicles: 0, customers: 0, unparsable: 0, noPhone: 0, written: 0, deleted: 0, unchanged: 0 };
  const ops = [];
  for(const b of Array.from(new Set(branches))){
    const want = {};
    const [vs, cs, cur] = await Promise.all([
      db.collection(colOf(b, 'vehicles')).select('plate', 'customerId').get(),
      db.collection(colOf(b, 'customers')).select('phone').get(),
      db.collection(COL).where('branch', '==', b).get()
    ]);
    vs.docs.forEach(d => {
      res.vehicles++;
      const x = lookupDocFor(b, 'v', d.id, d.data() || {});
      if(x) want[x.id] = x.data; else res.unparsable++;
    });
    cs.docs.forEach(d => {
      res.customers++;
      const x = lookupDocFor(b, 'c', d.id, d.data() || {});
      if(x) want[x.id] = x.data; else res.noPhone++;
    });
    const have = {};
    cur.docs.forEach(d => { have[d.id] = d.data() || {}; });
    Object.keys(want).sort().forEach(id => {
      if(have[id] && sig(have[id]) === sig(want[id])){ res.unchanged++; return; }
      ops.push({ id, data: Object.assign({}, want[id], { updatedAt: stamp }) });
    });
    Object.keys(have).sort().forEach(id => { if(!want[id]) ops.push({ id, del: true }); });
  }
  for(let i = 0; i < ops.length; i += BATCH_MAX){
    const batch = db.batch();
    ops.slice(i, i + BATCH_MAX).forEach(op => {
      const ref = db.collection(COL).doc(op.id);
      if(op.del) batch.delete(ref); else batch.set(ref, op.data);
    });
    await batch.commit();
    ops.slice(i, i + BATCH_MAX).forEach(op => { if(op.del) res.deleted++; else res.written++; });
  }
  return res;
}

module.exports = { plateKeyOf, phoneKeysOf, lookupDocFor, onSourceWritten, backfill, docIdOf, COL };
