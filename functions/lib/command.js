// แยกคำสั่ง !<เลขคิว> [dd/mm[/yy|yyyy]] (spec ข้อ 6.1 + ข้อตัดสินเจ้าของ 90 วัน)
// ข้อความที่ไม่ตรงรูปแบบทั้งข้อความ = null (Bot ต้องเงียบ)
// (12 ธ.ค. 2569 line-bot-branch-lookup) + ตัวย่อสาขา !ด4 / !ว4 / !ส4 และคำสั่งค้น !ทะเบียน / !ทบ / !โทร (parseLookup)
'use strict';
const { thaiToday, isValidDate, daysAgo } = require('./dates.js');

const MAX_DAYS_BACK = 90;
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
// เลขคิว: ตัวเลข 1–3 หลัก มีตัวอักษรนำหน้าได้ไม่เกิน 2 ตัว (เช่น A17) · วันที่ d/m หรือ d/m/yy หรือ d/m/yyyy
// ตัวย่อสาขาไทย 1 ตัวติด ! ได้: ด=ดอนเมือง ว=วงเวียนใหญ่ ส=สมุทรสาคร (ไม่มี = สาขาของกลุ่ม)
//   ตัวอื่น (!ก4) / ซ้อน (!วว4) / เว้นวรรค (!ว 4) = ไม่ตรง -> null (เงียบ) · ไม่มีตัวย่อ = ผลเหมือนเดิมทุกฟิลด์ (B1)
const CMD_RE = /^!([ดวส])?([A-Za-z]{0,2}\d{1,3})(?:[ \t]+((\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?))?$/;
const PREFIX_BRANCH = { 'ด': 'donmueang', 'ว': 'wongwianyai', 'ส': 'samutsakhon' };
const BRANCH_PREFIX = { donmueang: 'ด', wongwianyai: 'ว', samutsakhon: 'ส' };

function toArabic(s){
  return s.replace(/[๐-๙]/g, ch => String(THAI_DIGITS.indexOf(ch)));
}

function parseCommand(text, now){
  if(typeof text !== 'string') return null;
  const typed = text.trim().replace(/^！/, '!');
  if(typed.length > 40 || typed.charAt(0) !== '!') return null;
  const m = CMD_RE.exec(toArabic(typed));
  if(!m) return null;
  const queue = m[2];
  const extra = {};                                 // ไม่มีตัวย่อ/วันที่ = ไม่มีฟิลด์เพิ่ม
  if(m[1] !== undefined) extra.prefix = PREFIX_BRANCH[m[1]];
  if(m[3] !== undefined) extra.dateText = m[3];
  const today = thaiToday(now || new Date());
  if(m[4] === undefined) return Object.assign({ kind: 'query', queue, y: today.y, m: today.m, d: today.d, typed }, extra);

  const d = Number(m[4]), mo = Number(m[5]);
  if(!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12)) return Object.assign({ kind: 'bad-date', typed }, extra);
  let y;
  if(m[6] === undefined){
    // ไม่ระบุปี = ปีนี้ ถ้าวันนั้นยังไม่ถึงให้ถือเป็นปีที่แล้ว (C7)
    y = today.y;
    if(Date.UTC(y, mo - 1, d) > Date.UTC(today.y, today.m - 1, today.d)) y -= 1;
  } else if(m[6].length === 2){
    y = 2500 + Number(m[6]) - 543;            // ปีสองหลัก = พ.ศ. 25xx ตามที่แอปพิมพ์
  } else {
    y = Number(m[6]);
    if(y >= 2400) y -= 543;                    // ปีสี่หลัก ≥ 2400 = พ.ศ.
  }
  if(!isValidDate(y, mo, d)) return Object.assign({ kind: 'bad-date', typed }, extra);
  if(daysAgo(today, y, mo, d) > MAX_DAYS_BACK) return Object.assign({ kind: 'too-old', typed, y, m: mo, d }, extra);
  return Object.assign({ kind: 'query', queue, y, m: mo, d, typed }, extra);
}

// ---------------------------------------------------------------- คำสั่งค้น (line-bot-branch-lookup ข้อ 5.1–5.3)
// "!ทะเบียน <คำค้น>" / "!ทบ <คำค้น>" / "!โทร <คำค้น>" (รับ ！ และเลขไทย) · เว้นวรรคหลังคำนำหน้า หรือไม่เว้นก็ได้ (ดู NOSPACE_*)
// คืน null = ไม่ใช่คำสั่งค้น · { kind:'lookup', type, mode, key } · { kind:'lookup-help', type } (คำค้นไม่ผ่านกติกา)
// ผลนี้มีทะเบียน/เบอร์ ห้ามส่งลง log (ใช้แค่ type / mode)
const LOOKUP_RE = /^!(ทะเบียน|ทบ|โทร)([ \t\u00A0\u3000]+)?([\s\S]*)$/;
// ไม่เว้นวรรค (เพิ่มเติม 12 ธ.ค. 2569 บ่าย): ทบ/ทะเบียน ต้องตามด้วยเลข (หรืออักษรทะเบียน 1–3 ตัวแล้วเลข เช่น !ทะเบียนกข1234) · โทร ต้องตามด้วยเลขหรือ + · !ทบทวน / !โทรหา = ไม่ใช่คำสั่ง
const NOSPACE_PLATE_RE = /^(?:[0-9๐-๙]|[ก-ฮ]{1,3}[0-9๐-๙])/;
const NOSPACE_PHONE_RE = /^[0-9๐-๙+]/;
const PLATE_RE = /^(\d{0,2})([ก-ฮ]{1,3})(\d{1,4})/;
const MAX_QUERY_LEN = 30;

// คีย์ทะเบียน (ข้อ 5.2): เลขไทย->อารบิก · ตัวใหญ่ · ตัดช่องว่าง - . / · เลขนำ+อักษร+เลขท้าย · ส่วนที่เหลือ (จังหวัด) ตัดทิ้ง
function plateKeyOf(raw){
  if(typeof raw !== 'string') return null;
  const s = toArabic(raw).toUpperCase().replace(/[\s\-./]/g, '');
  const m = PLATE_RE.exec(s);
  return m ? { plateKey: m[1] + m[2] + m[3], plateNum: m[3] } : null;
}
// เบอร์เดียว (ข้อ 5.3): ตัดที่ไม่ใช่ตัวเลข · 66 + 8–9 หลัก -> 0 · ต้องเป็น 0 + 8–9 หลัก
function phoneKeyOf(raw){
  let d = toArabic(String(raw == null ? '' : raw)).replace(/\D/g, '');
  if(/^66\d{8,9}$/.test(d)) d = '0' + d.slice(2);
  return /^0\d{8,9}$/.test(d) ? d : null;
}

function parseLookup(text){
  if(typeof text !== 'string') return null;
  const typed = text.trim().replace(/^！/, '!');
  const m = LOOKUP_RE.exec(typed);
  if(!m) return null;
  const type = m[1] === 'โทร' ? 'phone' : 'plate';
  if(!m[2] && m[3] && !(type === 'phone' ? NOSPACE_PHONE_RE : NOSPACE_PLATE_RE).test(m[3])) return null;
  const q = (m[3] || '').trim();
  const help = { kind: 'lookup-help', type };
  if(!q || q.length > MAX_QUERY_LEN) return help;
  if(type === 'phone'){
    const k = phoneKeyOf(q);
    return k ? { kind: 'lookup', type, mode: 'full', key: k } : help;
  }
  const num = toArabic(q).replace(/[\s\-./]/g, '');
  if(/^\d{3,4}$/.test(num)) return { kind: 'lookup', type, mode: 'num', key: num };   // ทะเบียนบางส่วน = เลขท้าย 3–4 หลัก
  const pk = plateKeyOf(q);
  return pk ? { kind: 'lookup', type, mode: 'full', key: pk.plateKey } : help;
}

module.exports = { parseCommand, parseLookup, plateKeyOf, phoneKeyOf, toArabic, MAX_DAYS_BACK, PREFIX_BRANCH, BRANCH_PREFIX };
