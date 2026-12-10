// ตัวจัดรูปข้อความบอทสรุปยอดอนุมัติ — FMT-* ของ UX (spec ## UX/UI U2) + S-11 / S-12 · pure
//
// ทุกค่าที่พนักงานพิมพ์ (ทะเบียน / ยี่ห้อ / รุ่น / เลขงาน / คิว) ถือว่าปลอมได้ (security ข้อ 0 / 4):
//  - อักขระควบคุม / กลับทิศ / ซ่อน -> ช่องว่าง แล้วยุบ (กันบรรทัดปลอมในข้อความ · S-11)
//  - มี "://" "www." "line.me" "lin.ee" หรือโดเมนเปล่า (หลัง NFKC) -> "-" ทั้งฟิลด์ · ตัด "@" (S-12)
//  - ตัดความยาวไม่กลางสระบน/ล่าง/วรรณยุกต์ + "…" (FMT-CLEAN) · ความยาวนับด้วย string.length
'use strict';

const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const URLISH_RE = /:\/\/|www\.|line\.me|lin\.ee/i;
// โดเมนเปล่า "bit.ly/x1" "evil.co" — TLD ต้องเป็นตัวอักษร 2+ ตัว ตามด้วย "/" หรือจบ · "Vios 1.5" / "2.8 4x4" ไม่เข้า
const BARE_DOMAIN_RE = /[a-z0-9-]+\.[a-z]{2,}(?:\/|$)/i;
function isUrlish(s){
  const n = s.normalize('NFKC').trim();     // ตรวจบนค่าที่ normalize แล้ว (กัน "ｌｉｎｅ．ｍｅ") · ค่าที่แสดงยังเป็นของเดิม
  return URLISH_RE.test(n) || BARE_DOMAIN_RE.test(n);
}
const THAI_MARK_RE = /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/;     // สระบน/ล่าง/วรรณยุกต์ (ห้ามตัดก่อนตัวนี้)
const ELLIPSIS = '\u2026';
const PLATE_MAX = 12;                         // FMT-CAR (เข้มกว่า S-12 ที่ 20)
const MODEL_MAX = 24;                         // FMT-MODEL (เข้มกว่า S-12 ที่ 40)
const QUEUE_MAX = 8;
const JOBNO_MAX = 20;

const DAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function cleanText(s, max){
  s = String(s == null ? '' : s).replace(CTRL_RE, ' ');
  if(isUrlish(s)) return '-';
  s = s.replace(/@/g, '').replace(/\s+/g, ' ').trim();
  if(max && s.length > max){
    let cut = max - 1;
    while(cut > 0 && THAI_MARK_RE.test(s[cut])) cut--;   // ตัวถัดจากจุดตัดเป็นสระ/วรรณยุกต์ -> ถอยไปก่อนพยัญชนะ
    s = s.slice(0, cut).replace(/\s+$/, '') + ELLIPSIS;
  }
  return s;
}

// FMT-MONEY: fmtMoney ของแอป แล้วตัด ".00" ท้ายเท่านั้น (ไม่ปัด)
function fmtBaht(n, S){ return S.fmtMoney(n).replace(/\.00$/, '') + ' บาท'; }

// FMT-AMT
function fmtAmt(car, S){
  car = car || {};
  if(car.bad) return 'ตรวจสอบยอด';
  if(car.kind === 'n') return 'ยังไม่ใส่ราคา';
  if(car.kind === 'e') return 'ประเมิน ' + fmtBaht(car.amt, S);
  return fmtBaht(car.amt, S);
}

// FMT-CAR: ทะเบียน -> คิว -> งาน -> ไม่ระบุทะเบียน · ห้ามใช้ id เอกสาร
function fmtCar(car){
  car = car || {};
  const plate = cleanText(car.plate, PLATE_MAX);
  if(plate) return plate;
  const q = cleanText(car.queueNo, QUEUE_MAX);
  if(q) return 'คิว ' + q;
  const j = cleanText(car.jobNumber, JOBNO_MAX);
  if(j) return 'งาน ' + j;
  return 'ไม่ระบุทะเบียน';
}

// FMT-MODEL
function fmtModel(car){
  car = car || {};
  return cleanText((car.brand || '') + ' ' + (car.model || ''), MODEL_MAX) || 'ไม่ระบุรุ่น';
}

function splitKey(k){ const p = String(k).split('-').map(Number); return { y: p[0], m: p[1], d: p[2] }; }

// FMT-DATE: 'พ. 9 ธ.ค. 69'
function fmtDateLong(dayKey){
  const { y, m, d } = splitKey(dayKey);
  return DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + ' ' + d + ' ' + MONTHS[m - 1] + ' ' + String(y + 543).slice(-2);
}

// FMT-DSHORT: '5 ธ.ค.' · ปีไม่ตรงกับวันนี้ -> '28 ธ.ค. 68'
function fmtDateShort(dayKey, todayKey){
  const { y, m, d } = splitKey(dayKey);
  const ty = splitKey(todayKey).y;
  return d + ' ' + MONTHS[m - 1] + (y !== ty ? ' ' + String(y + 543).slice(-2) : '');
}

module.exports = { cleanText, fmtBaht, fmtAmt, fmtCar, fmtModel, fmtDateLong, fmtDateShort };
