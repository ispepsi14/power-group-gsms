// ทางเดียวที่ส่งข้อความแบบ push ได้ในโค้ดทั้ง functions/ (backend.md ข้อ 7 · security ข้อ 1 · S-1, S-2, S-5, S-21)
// createSummaryPusher(getToken, getTargetGroupId, opts) -> { push(messages) }
//
// กติกา (ห้ามถอด):
//  - push() ไม่รับปลายทาง — ปลายทางมาจาก getTargetGroupId() (secret ฝั่งเซิร์ฟเวอร์) เท่านั้น (S-1, S-3)
//  - groupId ต้องตรง /^C[0-9a-f]{32}$/ ทุกครั้ง ไม่งั้นไม่เรียก fetch (S-2)
//  - messages: text 1-2 ตัว ({ type:'text', text } · ยาว 1-5000 · S-5) หรือ flex 1 ตัวเดี่ยว ๆ (line-flex-summary FS1 / FB3)
//    flex ต้องผ่าน approvalFlex.validateFlexMessage (allow-list · ไม่มี action / uri / รูป / ปุ่ม) · ห้าม flex คู่กับ text
//    body ที่ส่ง = สำเนาที่ตรวจแล้วเท่านั้น (ห้าม JSON.stringify(messages) ตรง ๆ) · ไม่มี multicast / broadcast
//  - X-Line-Retry-Key (uuid v4) 1 ค่าต่อ push() · retry ไม่เกิน 1 ครั้งด้วย key เดิม เฉพาะเน็ตสะดุด / timeout / 500 502 503 504
//    4xx ทุกตัว (รวม 429) ไม่ retry · 409 = LINE รับ key นี้ไปแล้ว -> ok (PM ตัดสิน Q-2 · S-21 ฉบับแก้)
//  - error ที่โยนมีแค่ code: line-<status> / line-network / line-timeout / line-bad-target / line-bad-message / line-no-token
//    ไม่มี body / header / token / groupId (S-9)
//  - ไม่ส่งต่อให้ handler.js ของ webhook · createLineClient ใน lineApi.js ไม่เปลี่ยน
'use strict';
const crypto = require('crypto');
const { validateFlexMessage } = require('./approvalFlex.js');

const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const GROUP_ID_RE = /^C[0-9a-f]{32}$/;
const TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 1000;
const RETRYABLE = [500, 502, 503, 504];
const MAX_TEXT_LEN = 5000;

function codeError(code){
  const e = new Error(code);
  e.code = code;
  return e;
}

function validMessages(messages){
  return Array.isArray(messages) && messages.length >= 1 && messages.length <= 2 && messages.every(m =>
    m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).sort().join(',') === 'text,type' &&
    m.type === 'text' && typeof m.text === 'string' && m.text.length >= 1 && m.text.length <= MAX_TEXT_LEN);
}

// -> messages ที่จะใส่ใน body (สำเนาที่ตรวจแล้ว) | null
function cleanMessages(messages){
  if(Array.isArray(messages) && messages.length === 1 && messages[0] && typeof messages[0] === 'object' && messages[0].type === 'flex'){
    const v = validateFlexMessage(messages[0]);
    return v ? [v] : null;
  }
  if(!validMessages(messages)) return null;
  return messages.map(m => ({ type: 'text', text: m.text }));
}

function createSummaryPusher(getToken, getTargetGroupId, opts){
  opts = opts || {};
  const doFetch = opts.fetch || ((u, o) => fetch(u, o));
  const uuid = opts.uuid || (() => crypto.randomUUID());
  const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
  const maxRetries = Number(opts.maxRetries == null ? 1 : opts.maxRetries) >= 1 ? 1 : 0;   // ช่วง 0-1 เท่านั้น

  async function push(messages){
    let to = '';
    try { const g = getTargetGroupId(); to = typeof g === 'string' ? g.trim() : ''; } catch(e){ to = ''; }
    if(!GROUP_ID_RE.test(to)) throw codeError('line-bad-target');
    const clean = cleanMessages(messages);
    if(!clean) throw codeError('line-bad-message');
    let token = '';
    try { token = String(getToken() || ''); } catch(e){ token = ''; }
    if(!token) throw codeError('line-no-token');

    const retryKey = uuid();
    const body = JSON.stringify({ to, messages: clean });
    for(let attempt = 0; ; attempt++){
      const canRetry = attempt < maxRetries;
      let res;
      try {
        res = await doFetch(PUSH_URL, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Line-Retry-Key': retryKey },
          body,
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch(e){
        const code = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'line-timeout' : 'line-network';
        if(canRetry){ await sleep(RETRY_DELAY_MS); continue; }
        throw codeError(code);
      }
      const status = res && Number(res.status);
      if(res && res.ok) return { ok: true };
      if(status === 409) return { ok: true, dup: true };
      if(RETRYABLE.indexOf(status) >= 0 && canRetry){ await sleep(RETRY_DELAY_MS); continue; }
      throw codeError(status ? 'line-' + status : 'line-network');
    }
  }
  return { push };
}

module.exports = { createSummaryPusher };
