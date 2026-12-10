// การ์ดสรุปยอดแบบ LINE Flex (spec docs/specs/line-flex-summary.md · UX U1..U7 · Security FS1..FS8 · Backend FB1..FB11) · pure
//
// ไฟล์นี้มี 2 หน้าที่ (ห้ามมี I/O · ห้าม require firebase-*):
//  1) validateFlexMessage() — ตัวตรวจ allow-list เพียงชุดเดียว ใช้ร่วมกันทั้งบอท (ก่อน push · FS2) ตัวส่ง push (FB3)
//     และ !ยอด (ก่อน reply · FB4) · คืน "สำเนาที่ตรวจแล้ว" (deep copy เฉพาะคีย์ที่อนุญาต) หรือ null · ไม่ throw
//  2) build*Flex() — ประกอบการ์ดจาก "ข้อมูลสาขา" ก้อนเดียวกับข้อความ text (ledgerTotals / carryOver)
//     ห้ามคิดยอดใหม่ในไฟล์นี้ · เงินทุกตัวผ่าน F.fmtBaht / F.fmtAmt · ค่าที่พนักงานพิมพ์ผ่าน F.fmtCar / F.fmtModel
//
// กติกา (ห้ามถอด):
//  - การ์ดสร้างเป็น object แล้ว JSON.stringify ทีเดียว · ห้ามต่อสตริง JSON (FS4)
//  - ไม่มี action / uri / url / รูป / ปุ่ม / hero / quickReply / sender (FS1 · ข้อ 6)
//  - altText = ชื่อสาขา (จากค่าตั้ง) + วันเวลา + จำนวนคัน + ยอดเงินเท่านั้น · ห้ามทะเบียน/รุ่น (FS6 / FB7)
//  - ใบอนุมัติยอด 0 (kind n) = "เคลม (ไม่มีค่าใช้จ่าย)" ไม่ใช่ "ยังไม่ใส่ราคา" (เจ้าของตัดสินข้อ 2)
//  - ขนาดนับเป็นไบต์ UTF-8 (FS3): เพดาน LINE bubble 30 KB / message 50 KB · เพดานภายใน 25 / 45 KB (FB5)
'use strict';
const F = require('./approvalFormat.js');
const { fmtThaiTime } = require('./dates.js');
const { thaiDayKey } = require('./approvalCore.js');
const { branchName } = require('./approvalConfig.js');

const CLAIM = 'เคลม (ไม่มีค่าใช้จ่าย)';
const LIMITS = { bubbleLine: 30 * 1024, msgLine: 50 * 1024, bubble: 25 * 1024, msg: 45 * 1024,
  bubbles: 12, alt: 400, text: 2000, depth: 6 };
const MAX_BRANCH_BUBBLES = LIMITS.bubbles - 1;          // ใบรวม + 11 สาขา (ข้อ 7)
const PLATES_MAX = 5;                                   // ทะเบียนรถเคลมต่อสาขา (U6)
// สีรอบ 3 Pearl White & Champagne Gold (spec "## UX/UI รอบ 3" R3-1 · FS-R2-2): freeze · ไม่มีเขียว / เส้นแดงแบรนด์อีกแล้ว
// รอบ 5 (owner "สีทั้งกรอบ"): body + footer ไล่สีบน→ล่าง (180deg) ทั้งใบ · ตัวรอง/ท้ายการ์ด/฿ เข้มขึ้นให้ ≥4.5:1 บนสีล่างสุด
//   pearl body #FBF7EE→#F6EFDD (body) →#F1E6CC (footer) · label 5.72 · foot 6.20 · baht 5.40 · ink 13.62 · money 11.80 · warn 5.58 (บน #F1E6CC)
// รอบ 6 (owner: เคลมแดง / ยังไม่เสนอราคาส้ม): claim #B42318 (ต่ำสุด 4.77 · ทุก bodyTop/Mid/End + warnBg)
//   notQuoted: owner ขอ #B45309 แต่ได้แค่ 3.99 บน #ECE1F8 → ใช้ #92400E (UX/coordinator · body top/mid 5.64–6.63 · warnBg 6.25 · footer ล่างสุด ≥5.14)
const COLOR = Object.freeze({ hdrStart: '#FBF7EE', hdrEnd: '#EFE2C4', hdrSolid: '#FBF7EE', hdrText: '#14284B', hdrSub: '#6B4F1D',
  tickBg: '#C9A54A', tick: '#14284B', gold: '#C9A54A', money: '#14284B', baht: '#735816',
  bodyTop: '#FBF7EE', bodyMid: '#F6EFDD', bodyEnd: '#F1E6CC',
  ink: '#1B1D20', label: '#5C5758', sep: '#E0D2B0', warn: '#B3141A', warnBg: '#FDEDED', foot: '#5A5247',
  unknownDot: '#6E696A',
  claim: '#B42318', notQuoted: '#92400E' });
// สีพาสเทลต่อสาขา คีย์ = branch id (ห้ามใช้ชื่อไทย · FS-R2-1) · null-prototype + freeze ทุกชั้น
//   start/end = หัว (90deg) · bodyTop→bodyMid = body · bodyMid→bodyEnd = footer (180deg) · sep = เส้นคั่นโทนสาขา
//   contrast บน bodyEnd (เข้มสุด): label ≥5.15 · foot ≥5.58 · text(฿) ≥7.34 · ink ≥12.26 · money ≥10.62 · warn ≥5.03
const BRANCH_COLOR = Object.freeze(Object.assign(Object.create(null), {
  donmueang:   Object.freeze({ start: '#C9DFF6', end: '#EAF4FD', text: '#0B3A66', dot: '#1F6FC0',
    bodyTop: '#EAF4FD', bodyMid: '#DFEEFA', bodyEnd: '#D6E8F8', sep: '#B9D3EE' }),
  wongwianyai: Object.freeze({ start: '#F9CFD5', end: '#FDEDEA', text: '#7A1F35', dot: '#C73562',
    bodyTop: '#FDEDEF', bodyMid: '#FBE3E7', bodyEnd: '#F9D9DF', sep: '#EFC2CC' }),
  samutsakhon: Object.freeze({ start: '#DCCDF7', end: '#F4E9FA', text: '#4B2A7A', dot: '#7A4CC4',
    bodyTop: '#F4ECFB', bodyMid: '#ECE1F8', bodyEnd: '#E4D6F5', sep: '#D2BFEE' })
}));
// ตัวช่วยเดียว: own-property เท่านั้น · ไม่รู้จัก (รวม __proto__ / constructor / ไม่ใช่สตริง) = null -> ผู้เรียกใช้หัวมุก / จุดเทา
function branchColor(id){
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(BRANCH_COLOR, id) ? BRANCH_COLOR[id] : null;
}
// โทนตัวการ์ด (body / footer / เส้นคั่น / ฿): สาขาที่รู้จัก = พาสเทลของสาขา · อื่น ๆ (ใบรวม / ไม่รู้จัก) = มุก→แชมเปญ + เส้นทอง
const PEARL_TONE = Object.freeze({ top: COLOR.bodyTop, mid: COLOR.bodyMid, end: COLOR.bodyEnd, line: COLOR.gold, sep: COLOR.sep, baht: COLOR.baht });
function bodyTone(id){
  const c = branchColor(id);
  return c ? { top: c.bodyTop, mid: c.bodyMid, end: c.bodyEnd, line: c.sep, sep: c.sep, baht: c.text } : PEARL_TONE;
}
// gradient ที่ตัวตรวจยอมรับ = [start, end, angle] ตรงกันทั้งสามค่า · สร้างจากค่าคงที่ชุดเดียวกับ builder (ห้ามพิมพ์ hex ซ้ำ)
//   หัว = 90deg · body / footer = 180deg (บน→ล่าง) · คู่หัวที่ 180deg / คู่ body ที่ 90deg = ปฏิเสธ
const GRADIENTS = Object.freeze([
  Object.freeze([COLOR.hdrStart, COLOR.hdrEnd, '90deg']),
  Object.freeze([COLOR.bodyTop, COLOR.bodyMid, '180deg']),
  Object.freeze([COLOR.bodyMid, COLOR.bodyEnd, '180deg'])].concat(
  ...Object.keys(BRANCH_COLOR).map(k => { const c = BRANCH_COLOR[k]; return [
    Object.freeze([c.start, c.end, '90deg']),
    Object.freeze([c.bodyTop, c.bodyMid, '180deg']),
    Object.freeze([c.bodyMid, c.bodyEnd, '180deg'])]; })));
const ELLIPSIS = '\u2026';
const THAI_MARK_RE = /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/;      // สระบน/ล่าง/วรรณยุกต์ (ห้ามตัดก่อนตัวนี้ · เหมือน cleanText)

function flexBytes(x){ return Buffer.byteLength(JSON.stringify(x), 'utf8'); }

// ======================================================================== ตัวตรวจ (FS1 / FB3)
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const SIZES = ['xxs', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl', '3xl', '4xl', '5xl'];
const SPACES = ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl'];
const oneOf = list => v => list.indexOf(v) >= 0;
const isHex = v => typeof v === 'string' && HEX_RE.test(v);
const isPad = v => SPACES.indexOf(v) >= 0 || (typeof v === 'string' && /^\d{1,2}px$/.test(v));
const isFlex = v => Number.isInteger(v) && v >= 0 && v <= 10;
const isText = v => typeof v === 'string' && v.length >= 1 && v.length <= LIMITS.text;
// ค่าของแต่ละคีย์: ฟังก์ชัน = ค่าเดี่ยว · 'box' = โหนด box ลูก · 'nodes' = อาร์เรย์โหนด · 'bubbles' · 'gradient'
const SCHEMA = {
  bubble: { size: oneOf(['nano', 'micro', 'kilo', 'mega', 'giga']), header: 'box', body: 'box', footer: 'box' },
  carousel: { contents: 'bubbles' },
  box: { layout: oneOf(['horizontal', 'vertical', 'baseline']), contents: 'nodes', backgroundColor: isHex, background: 'gradient',
    height: oneOf(['24px', '2px', '4px']), width: oneOf(['24px', '2px', '4px']),
    justifyContent: oneOf(['center']), alignItems: oneOf(['center']), paddingAll: isPad, paddingTop: isPad, paddingBottom: isPad, paddingStart: isPad, paddingEnd: isPad,
    spacing: oneOf(SPACES), margin: oneOf(SPACES), cornerRadius: oneOf(['12px', 'sm']), flex: isFlex },
  text: { text: isText, size: oneOf(SIZES), weight: oneOf(['regular', 'bold']), color: isHex, align: oneOf(['start', 'end', 'center']),
    wrap: v => typeof v === 'boolean', margin: oneOf(SPACES), flex: isFlex, gravity: oneOf(['top', 'bottom', 'center']) },
  separator: { margin: oneOf(SPACES), color: isHex },
  filler: { flex: isFlex }
};
const REQUIRED = { bubble: [], carousel: ['contents'], box: ['layout', 'contents'], text: ['text'], separator: [], filler: [] };
const BAD = {};                                         // ตัวโยนภายใน (ไม่หลุดออกนอก validateFlexMessage)

// object ธรรมดาเท่านั้น · อ่านค่าผ่าน descriptor (getter / toJSON / prototype แปลก = ปฏิเสธ)
function ownValues(o){
  if(!o || typeof o !== 'object' || Array.isArray(o)) throw BAD;
  const p = Object.getPrototypeOf(o);
  if(p !== Object.prototype && p !== null) throw BAD;
  const out = {};
  Object.keys(o).forEach(k => {
    const d = Object.getOwnPropertyDescriptor(o, k);
    if(!d || !('value' in d)) throw BAD;
    out[k] = d.value;
  });
  if(Object.getOwnPropertySymbols(o).length) throw BAD;
  return out;
}
function plainArray(a){
  if(!Array.isArray(a) || Object.getPrototypeOf(a) !== Array.prototype) throw BAD;
  const out = [];
  for(let i = 0; i < a.length; i++){
    const d = Object.getOwnPropertyDescriptor(a, i);
    if(!d || !('value' in d)) throw BAD;
    out.push(d.value);
  }
  return out;
}
function copyGradient(g){
  const v = ownValues(g);
  if(Object.keys(v).sort().join(',') !== 'angle,endColor,startColor,type') throw BAD;
  // ทุกคีย์ต้องเป็นค่าคงที่ของแบรนด์ (FS1 / เจ้าของตัดสินข้อ 3) · สีอื่น/มุมอื่น = ปฏิเสธ
  // คู่ (start,end) ต้องตรงกับคู่คงที่ทั้งคู่พร้อมกัน (FS-R2-2) · สำเนาเขียนจากค่าคงที่ ไม่ใช่จาก input
  if(v.type !== 'linearGradient') throw BAD;
  const hit = GRADIENTS.filter(q => q[0] === v.startColor && q[1] === v.endColor && q[2] === v.angle)[0];
  if(!hit) throw BAD;
  return { type: 'linearGradient', angle: hit[2], startColor: hit[0], endColor: hit[1] };
}
function copyNode(node, depth, want){
  if(depth > LIMITS.depth) throw BAD;
  const v = ownValues(node);
  const type = v.type;
  if(typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(SCHEMA, type)) throw BAD;
  if(want && type !== want) throw BAD;
  const rules = SCHEMA[type], out = { type };
  Object.keys(v).forEach(k => {
    if(k === 'type') return;
    if(!Object.prototype.hasOwnProperty.call(rules, k)) throw BAD;
    const rule = rules[k], x = v[k];
    if(rule === 'box') out[k] = copyNode(x, depth + 1, 'box');
    else if(rule === 'nodes') out[k] = plainArray(x).map(c => copyNode(c, depth + 1));
    else if(rule === 'bubbles'){
      const list = plainArray(x);
      if(list.length < 1 || list.length > LIMITS.bubbles) throw BAD;
      out[k] = list.map(b => copyNode(b, depth, 'bubble'));      // bubble ใน carousel นับชั้นเดียวกับ bubble เดี่ยว
    } else if(rule === 'gradient') out[k] = copyGradient(x);
    else if(rule(x)) out[k] = x;
    else throw BAD;
  });
  REQUIRED[type].forEach(k => { if(!(k in out)) throw BAD; });
  return out;
}
const bubblesIn = contents => contents.type === 'bubble' ? [contents] : contents.contents;

// -> สำเนาที่ตรวจแล้ว | null
function validateFlexMessage(m){
  try {
    const v = ownValues(m);
    if(Object.keys(v).sort().join(',') !== 'altText,contents,type' || v.type !== 'flex') return null;
    if(typeof v.altText !== 'string' || v.altText.length < 1 || v.altText.length > LIMITS.alt) return null;
    const top = ownValues(v.contents).type;
    if(top !== 'bubble' && top !== 'carousel') return null;
    const contents = copyNode(v.contents, 1);
    if(bubblesIn(contents).some(b => flexBytes(b) > LIMITS.bubbleLine)) return null;
    const out = { type: 'flex', altText: v.altText, contents };
    return flexBytes(out) > LIMITS.msgLine ? null : out;
  } catch(e){ return null; }
}

// ขนาดภายใน (FB5) ของการ์ดที่ตรวจแล้ว
function withinInternal(m){
  try { return bubblesIn(m.contents).every(b => flexBytes(b) <= LIMITS.bubble) && flexBytes(m) <= LIMITS.msg; }
  catch(e){ return false; }
}
function overLineLimit(m){
  try { return flexBytes(m) > LIMITS.msgLine || bubblesIn(m.contents).some(b => flexBytes(b) > LIMITS.bubbleLine); }
  catch(e){ return false; }
}

// ลองประกอบการ์ดทีละขั้น (เต็ม -> ลดรายการ) · ขั้นแรกที่ตรวจผ่านและอยู่ในเพดานภายใน = ใช้
// validate ส่งเข้ามาจากผู้เรียก (ตัวเดียวกับ export ของไฟล์นี้) · throw = หยุด · ตรวจไม่ผ่านที่ไม่ใช่เรื่องขนาด = หยุด
// -> { message } | { message: null, why: 'throw' | 'invalid' | 'size' }
function pickFlex(steps, validate){
  validate = validate || validateFlexMessage;
  let why = 'size';
  for(const step of steps){
    let m;
    try { m = step(); } catch(e){ return { message: null, why: 'throw' }; }
    const v = validate(m);
    if(v && withinInternal(v)) return { message: v };
    if(!v && !overLineLimit(m)) return { message: null, why: 'invalid' };
    why = 'size';
  }
  return { message: null, why };
}

// ======================================================================== ชิ้นส่วนการ์ด (U1)
const txt = (text, size, color, extra) => Object.assign({ type: 'text', text: String(text), size, color, wrap: true }, extra || {});
const separator = t => ({ type: 'separator', margin: 'md', color: (t || PEARL_TONE).sep });
const subhead = text => txt(text, 'xs', COLOR.label, { weight: 'bold', margin: 'md' });
const note = text => txt(text, 'xs', COLOR.label);
const indent = contents => ({ type: 'box', layout: 'vertical', paddingStart: 'lg', contents });
function row(label, value, o){
  o = o || {};
  const size = o.size || 'sm';
  return { type: 'box', layout: 'horizontal', contents: [
    txt(label, size, o.labelColor || COLOR.label, Object.assign({ flex: o.lf || 4 }, o.labelBold ? { weight: 'bold' } : {})),
    txt(value, size, o.valueColor || COLOR.ink, Object.assign({ flex: o.vf || 5, align: 'end' }, o.bold ? { weight: 'bold' } : {}))] };
}
const lineBox = (h, color) => ({ type: 'box', layout: 'vertical', height: h, backgroundColor: color, contents: [] });
const headGrad = (start, end, solid, contents) => ({ type: 'box', layout: 'vertical', paddingAll: 'lg', paddingBottom: 'md', spacing: 'xs',
  backgroundColor: solid, background: { type: 'linearGradient', angle: '90deg', startColor: start, endColor: end }, contents });
// หัวการ์ด real-time (R2-2 + R3-2): พาสเทลของสาขา + ตัวเข้มของสาขา + เส้นสีเข้มของสาขา (dot) 4px
//   สาขาไม่รู้จัก = หัวมุก + เส้นทอง 2px (ไม่มีวงกลมติ๊ก)
function realtimeHeader(title, sub, id){
  const c = branchColor(id);
  const kids = c ? [headGrad(c.start, c.end, c.start, [txt(title, 'lg', c.text, { weight: 'bold' }), txt(sub, 'xs', c.text)]), lineBox('4px', c.dot)]
                 : [headGrad(COLOR.hdrStart, COLOR.hdrEnd, COLOR.hdrSolid, [txt(title, 'lg', COLOR.hdrText, { weight: 'bold' }), txt(sub, 'xs', COLOR.hdrSub)]),
                    lineBox('2px', COLOR.gold)];
  return { type: 'box', layout: 'vertical', paddingAll: '0px', contents: kids };
}
// หัวการ์ดสรุป (ใบรวมของ !ยอด / สรุปเย็น + ใบสาขาที่ไม่รู้จัก · R3-1 / รอบ 4): มุก→ทองแชมเปญ + วงกลมติ๊กทอง (✓ กรมท่า) + เส้นทอง 2px
function header(title, sub){
  const tick = { type: 'box', layout: 'vertical', width: '24px', height: '24px', cornerRadius: '12px', backgroundColor: COLOR.tickBg,
    justifyContent: 'center', alignItems: 'center', flex: 0, contents: [txt('✓', 'sm', COLOR.tick, { weight: 'bold', align: 'center' })] };
  return { type: 'box', layout: 'vertical', paddingAll: '0px', contents: [
    headGrad(COLOR.hdrStart, COLOR.hdrEnd, COLOR.hdrSolid, [
      { type: 'box', layout: 'horizontal', alignItems: 'center', contents: [tick, txt(title, 'lg', COLOR.hdrText, { weight: 'bold', margin: 'md' })] },
      txt(sub, 'xs', COLOR.hdrSub)]),
    lineBox('2px', COLOR.gold)] };
}
// เลขเงินใหญ่ = fmtBaht ตัด " บาท" ท้าย (ตัวช่วยเดียว · ห้ามจัดรูปเงินเอง)
const bigNumber = (n, S) => F.fmtBaht(n, S).replace(/ บาท$/, '');
function bigMoney(n, S, t){
  return { type: 'box', layout: 'baseline', contents: [{ type: 'filler' },
    txt('฿', 'lg', (t || PEARL_TONE).baht, { weight: 'bold', flex: 0, wrap: false }),
    txt(bigNumber(n, S), 'xxl', COLOR.money, { weight: 'bold', flex: 0, margin: 'sm', wrap: false }),
    { type: 'filler' }] };
}
const vGrad = (a, b) => ({ type: 'linearGradient', angle: '180deg', startColor: a, endColor: b });
// footer ต่อสีจาก body (mid→end) ให้ทั้งกรอบไล่สีต่อเนื่อง · backgroundColor = สีสำรองทึบ
const footer = (hm, t) => ({ type: 'box', layout: 'vertical', paddingAll: 'sm', backgroundColor: t.mid, background: vGrad(t.mid, t.end),
  contents: [txt('POWER GROUP · ' + hm, 'xxs', COLOR.foot, { align: 'center' })] });
const warnBox = (text, color) => ({ type: 'box', layout: 'vertical', margin: 'md', paddingAll: 'sm', cornerRadius: 'sm', backgroundColor: COLOR.warnBg,
  contents: [txt(text, 'xs', color || COLOR.warn, { weight: 'bold' })] });
const emptyNote = () => txt('ไม่มีรายการวันนี้', 'sm', COLOR.label, { align: 'center', margin: 'md' });

// rest = แถวหลังเงินใหญ่ (ว่างได้ · ไม่ทิ้ง separator ลอย U6) · t = bodyTone(id) (รอบ 5: body/footer ไล่สีทั้งกรอบ)
function bubble(head, label, amount, rest, hm, S, t){
  t = t || PEARL_TONE;
  const body = [txt(label, 'xs', COLOR.label, { align: 'center' }), bigMoney(amount, S, t)];
  if(rest.length) body.push({ type: 'separator', margin: 'md', color: t.line });
  return { type: 'bubble', size: 'mega', header: head,
    body: { type: 'box', layout: 'vertical', paddingAll: 'lg', spacing: 'sm', backgroundColor: t.top, background: vGrad(t.top, t.mid),
      contents: body.concat(rest) },
    footer: footer(hm, t) };
}
function cutAlt(s){
  if(s.length <= LIMITS.alt) return s;
  let cut = LIMITS.alt - 1;
  while(cut > 0 && THAI_MARK_RE.test(s[cut])) cut--;
  return s.slice(0, cut) + ELLIPSIS;
}
const message = (alt, bubbles) => ({ type: 'flex', altText: cutAlt(alt),
  contents: bubbles.length === 1 ? bubbles[0] : { type: 'carousel', contents: bubbles } });

// ยอดของรถที่อนุมัติแล้ว: ไม่มีราคา (kind n) = เคลม · อื่น ๆ = fmtAmt เดิม
const approvedAmt = (c, S) => (!c.bad && c.kind === 'n') ? CLAIM : F.fmtAmt(c, S);
function amtColor(c){
  if(c.bad || (c.kind === 'n' && !c.approved)) return COLOR.warn;      // ตรวจสอบยอด / ยังไม่ใส่ราคา (รถยังไม่อนุมัติ)
  if(c.kind === 'e') return COLOR.label;
  return COLOR.ink;
}
// claimPlates = { list: [ทะเบียนที่ผ่าน fmtCar], more } · max = เพดานทะเบียน (0 = ไม่แสดงบรรทัด)
function platesLine(p, max){
  if(!p || !Array.isArray(p.list) || !p.list.length || !(max > 0)) return null;
  const list = p.list.slice(0, max), more = (p.more > 0 ? p.more : 0) + (p.list.length - list.length);
  return txt(list.join(' · ') + (more ? '  ' + ELLIPSIS + 'และอีก ' + more + ' คัน' : ''), 'xs', COLOR.claim);
}
// "ยังไม่เสนอราคา" (carryOver().notQuoted): "N คัน (วันนี้ a · ค้าง b)" · ไม่มีตัวแยกวัน (ข้อมูลรูปเก่า) = "N คัน"
const hasSplit = R => Number.isFinite(R.today) && Number.isFinite(R.prior);
function notQuotedText(R){
  R = R || {};
  return (R.count || 0) + ' คัน' + (hasSplit(R) ? ' (วันนี้ ' + R.today + ' · ค้าง ' + R.prior + ')' : '');
}
// แบบสั้นสำหรับข้อความ text fallback: ซ่อนช่องที่เป็น 0 ("N คัน (วันนี้ a)" / "N คัน (ค้าง b)") · การ์ดใช้แบบเต็ม
function notQuotedShort(R){
  R = R || {};
  if(!hasSplit(R)) return (R.count || 0) + ' คัน';
  const p = [];
  if(R.today) p.push('วันนี้ ' + R.today);
  if(R.prior) p.push('ค้าง ' + R.prior);
  return (R.count || 0) + ' คัน' + (p.length ? ' (' + p.join(' · ') + ')' : '');
}
// Σ notQuoted หลายสาขา (ใช้ร่วมกับ totalNow) · มีสาขาไหนไม่มีตัวแยกวัน = ผลรวมไม่มีตัวแยก
function sumNotQuoted(list){
  const z = { count: 0, today: 0, prior: 0 };
  let split = true;
  (list || []).forEach(R => {
    R = R || {};
    z.count += R.count || 0;
    if(hasSplit(R)){ z.today += R.today; z.prior += R.prior; } else split = false;
  });
  return split ? z : { count: z.count };
}
// รอบ 6: แถวเคลม = แดงเข้มทั้ง label/value · แถวยังไม่เสนอราคา = ส้มเข้มทั้ง label/value (สีจาก COLOR เท่านั้น)
const claimRow = n => row(CLAIM, n + ' คัน', { labelColor: COLOR.claim, valueColor: COLOR.claim });
const notQuotedRow = R => row('ยังไม่เสนอราคา', notQuotedText(R), { labelColor: COLOR.notQuoted, valueColor: COLOR.notQuoted });
const r2 = x => Math.round(x * 100) / 100;

// ======================================================================== การ์ด A — อนุมัติเพิ่ม (U3)
// o = { now, sections: [{ b, branchName, totals, cars, more, claimPlates }], all: { total, count } | null, listMax?, plateMax? }
//   totals = ledgerTotals() ของสมุดสาขา · cars = รถในรอบนี้ (readCars) · all = Σ ledgerTotals ทุกสาขา (null = อ่านไม่ได้)
function buildDigestFlex(o, S){
  const hm = fmtThaiTime(o.now.toISOString());
  const listMax = o.listMax == null ? Infinity : o.listMax, plateMax = o.plateMax == null ? PLATES_MAX : o.plateMax;
  let N = 0;
  const bubbles = o.sections.map(s => {
    const t = s.totals, cars = s.cars || [], more0 = s.more > 0 ? s.more : 0;
    const k = cars.length + more0;
    N += k;
    const shown = cars.slice(0, listMax), more = k - shown.length;
    const tone = bodyTone(s.b);
    const rest = [row('อนุมัติวันนี้', t.count + ' คัน')];
    if(t.noPrice){
      rest.push(claimRow(t.noPrice));
      const p = platesLine(s.claimPlates, plateMax);
      if(p) rest.push(p);
    }
    rest.push(separator(tone), subhead('คันที่เพิ่งอนุมัติ'));
    shown.forEach(c => rest.push(row(F.fmtCar(c) + ' · ' + F.fmtModel(c), approvedAmt(c, S),
      { labelColor: COLOR.ink, lf: 6, vf: 4, valueColor: amtColor(Object.assign({ approved: true }, c)) })));
    if(more) rest.push(note(ELLIPSIS + 'และอีก ' + more + ' คัน'));
    rest.push(separator(tone));
    rest.push(o.all
      ? row('รวมทุกสาขาวันนี้', F.fmtBaht(o.all.total, S) + ' (' + o.all.count + ' คัน)', { labelColor: COLOR.ink, labelBold: true, valueColor: COLOR.money, bold: true })
      : txt('รวมทุกสาขา: อ่านยอดไม่ได้', 'sm', COLOR.warn, { weight: 'bold' }));
    return bubble(realtimeHeader('อนุมัติเพิ่ม', 'สาขา' + s.branchName + ' · ' + k + ' คัน · ' + hm, s.b), 'ยอดอนุมัติวันนี้ (สาขานี้)', t.total, rest, hm, S, tone);
  });
  const head = o.sections.length === 1 ? 'อนุมัติเพิ่ม สาขา' + o.sections[0].branchName + ' ' + N + ' คัน'
                                        : 'อนุมัติเพิ่ม ' + o.sections.length + ' สาขา ' + N + ' คัน';
  return message(head + (o.all ? ' · รวมทุกสาขาวันนี้ ' + F.fmtBaht(o.all.total, S) : ''), bubbles);
}

// ======================================================================== การ์ด B / C — สรุป (U4 / U5)
// รวมตัวเลขของทุกสาขา (รวมสาขาที่เกิน 11 ด้วย · LF11) — บวกผลของ ledgerTotals / carryOver ไม่คิดใหม่
function sumSections(sections){
  const z = { total: 0, count: 0, claim: 0, qTotal: 0, qCount: 0, R: sumNotQuoted(sections.map(s => s.carry.notQuoted)) };
  sections.forEach(s => {
    const a = s.approved, q = s.carry.quoted;
    z.total += a.total; z.count += a.count; z.claim += a.noPrice;
    z.qTotal += q.total; z.qCount += q.count;
  });
  z.total = r2(z.total); z.qTotal = r2(z.qTotal);
  return z;
}
const WORDS = {
  B: { title: 'สรุปเย็น', approved: 'อนุมัติ', approvedLabel: 'อนุมัติวันนี้', quoted: 'ยกไปพรุ่งนี้' },
  C: { title: 'ยอด ณ ตอนนี้', approved: 'อนุมัติแล้ว', approvedLabel: 'อนุมัติแล้ววันนี้', quoted: 'ยังไม่อนุมัติ' }
};
function summaryBubble(sections, z, kind, today, hm, truncated, S){
  const W = WORDS[kind];
  const rest = [row(W.approved, z.count + ' คัน')];
  if(z.qCount) rest.push(row(W.quoted, F.fmtBaht(z.qTotal, S) + ' (' + z.qCount + ' คัน)'));
  if(z.claim) rest.push(claimRow(z.claim));
  if(z.R.count) rest.push(notQuotedRow(z.R));
  rest.push(separator(), subhead('แยกตามสาขา'));
  // แถวสาขา: ● สีจุดของสาขา (lookup ด้วย id) เป็นโหนดแยกหน้าชื่อ · ไม่รู้จัก = เทา (R2-3 · FS-R2-4)
  sections.slice(0, MAX_BRANCH_BUBBLES).forEach(s => {
    const c = branchColor(s.b);
    rest.push({ type: 'box', layout: 'baseline', contents: [txt('●', 'sm', c ? c.dot : COLOR.unknownDot, { flex: 0 }),
      txt(s.branchName, 'sm', COLOR.ink, { flex: 4, margin: 'sm' }), txt(F.fmtBaht(s.approved.total, S), 'sm', COLOR.ink, { flex: 5, align: 'end' })] });
  });
  if(sections.length > MAX_BRANCH_BUBBLES) rest.push(note(ELLIPSIS + 'และอีก ' + (sections.length - MAX_BRANCH_BUBBLES) + ' สาขา'));
  if(kind === 'C' && truncated) rest.push(warnBox('รถค้างเกิน 2,000 คัน ตัวเลขอาจไม่ครบ'));
  return bubble(header(W.title, F.fmtDateLong(today) + ' · ' + hm), W.approvedLabel + ' รวม ' + sections.length + ' สาขา', z.total, rest, hm, S);
}
function branchBubble(s, kind, today, hm, listMax, plateMax, S){
  const W = WORDS[kind], a = s.approved, q = s.carry.quoted, R = s.carry.notQuoted || { count: 0 };
  const stale = kind === 'B' ? (R.stale || 0) : 0;
  const rest = [];
  if(q.count){
    rest.push(row(W.quoted, F.fmtBaht(q.total, S) + ' (' + q.count + ' คัน)', { bold: true }));
    if(kind === 'B'){
      const days = [['today', 'เข้าวันนี้'], ['yesterday', 'เมื่อวาน'], ['older', 'เก่ากว่านั้น']]
        .filter(x => q.byDay[x[0]].count).map(x => row(x[1], q.byDay[x[0]].count + ' คัน', { size: 'xs' }));
      if(days.length) rest.push(indent(days));
      const shown = (s.cars || []).slice(0, listMax);
      shown.forEach(c => {
        rest.push(row(F.fmtCar(c) + ' · ' + F.fmtModel(c), F.fmtAmt(c, S), { labelColor: COLOR.ink, lf: 6, vf: 4, valueColor: amtColor(c) }));
        if(c.inDay && c.inDay < today) rest.push(indent([note('ค้างจาก ' + F.fmtDateShort(c.inDay, today))]));
      });
      if(q.count > shown.length) rest.push(note(ELLIPSIS + 'และอีก ' + (q.count - shown.length) + ' คัน'));
    }
  }
  if(a.noPrice){
    rest.push(claimRow(a.noPrice));
    if(kind === 'B'){ const p = platesLine(s.claimPlates, plateMax); if(p) rest.push(p); }
  }
  if(R.count) rest.push(notQuotedRow(R));
  if(stale) rest.push(warnBox('ใบค้างเกิน 7 วัน ' + stale + ' ใบ — ควรปิดงานในแอป', COLOR.notQuoted));
  if(!a.count && !q.count && !R.count && !stale) rest.push(emptyNote());
  const sub = kind === 'C' ? 'ยอด ณ ตอนนี้ · ' + hm : 'สรุปเย็น · ' + F.fmtDateLong(today);
  // รอบ 4: ใบสาขาใช้หัวพาสเทลของสาขา (ตัวเดียวกับ real-time) · ไม่รู้จัก = หัวมุกเดิม (มีวงกลมติ๊ก)
  const head = branchColor(s.b) ? realtimeHeader('สาขา' + s.branchName, sub, s.b) : header('สาขา' + s.branchName, sub);
  return bubble(head, W.approvedLabel + ' ' + a.count + ' คัน', a.total, rest, hm, S, bodyTone(s.b));
}
function buildSummary(kind, o, S){
  const today = thaiDayKey(o.now), hm = fmtThaiTime(o.now.toISOString());
  const listMax = o.listMax == null ? 5 : o.listMax, plateMax = o.plateMax == null ? PLATES_MAX : o.plateMax;
  const z = sumSections(o.sections);
  const bubbles = [summaryBubble(o.sections, z, kind, today, hm, o.truncated, S)]
    .concat(o.sections.slice(0, MAX_BRANCH_BUBBLES).map(s => branchBubble(s, kind, today, hm, listMax, plateMax, S)));
  const alt = kind === 'C' ? 'ยอด ณ ตอนนี้ ' + hm : 'สรุปเย็น ' + F.fmtDateLong(today);
  return message(alt + ' · อนุมัติรวม ' + F.fmtBaht(z.total, S) + ' (' + z.count + ' คัน)', bubbles);
}
// o = { now, sections: [{ b, branchName, approved, carry, cars, claimPlates }], listMax?, plateMax? }
function buildEveningFlex(o, S){ return buildSummary('B', o, S); }
// o = { now, sections: [{ b, approved, carry }], truncated } · ตัวเลขล้วน ไม่มีรถ/ทะเบียน (เจ้าของตัดสินข้อ 2)
function buildTotalFlex(o, S){
  const sections = o.sections.map(s => ({ b: s.b, branchName: branchName(s.b), approved: s.approved, carry: s.carry }));
  return buildSummary('C', { now: o.now, sections, truncated: o.truncated, listMax: 0, plateMax: 0 }, S);
}

module.exports = { CLAIM, LIMITS, PLATES_MAX, flexBytes, validateFlexMessage, withinInternal, pickFlex, approvedAmt,
  notQuotedText, notQuotedShort, sumNotQuoted,
  buildDigestFlex, buildEveningFlex, buildTotalFlex };
// ชิ้นส่วนการ์ดชุดเดียวกันให้ approvalFlexMore.js (line-bot-more-commands MB9) · ห้ามมีชุดสี/ตัวตรวจชุดที่สอง
module.exports.parts = Object.freeze({ COLOR, PEARL_TONE, ELLIPSIS, txt, row, note, indent, separator, subhead, warnBox,
  header, realtimeHeader, bubble, footer, vGrad, message, branchColor, bodyTone, claimRow });
