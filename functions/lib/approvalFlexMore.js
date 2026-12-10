// การ์ด Flex ของ !ยอดเดือน / !ค้าง / สรุปเช้า (spec docs/specs/line-bot-more-commands.md MU1..MU6 · MB9) · pure
//
// กติกา (ห้ามถอด · เหมือน approvalFlex.js):
//  - ใช้ชิ้นส่วน/สีชุดเดียวกับ approvalFlex.parts (รอบ 3–6): ใบรวม = หัวมุก→แชมเปญ + ✓ · ใบสาขา = พาสเทลทั้งใบ ไม่มี ✓
//    claim #B42318 · ยังไม่เสนอราคา/ค้าง = notQuoted #92400E · ห้ามพิมพ์ hex ใหม่ในไฟล์นี้
//  - ไม่มี action / uri / url / รูป · ผู้เรียกต้องผ่าน validateFlexMessage ก่อนส่งเสมอ
//  - ค่าที่พนักงานพิมพ์ผ่าน F.fmtCar / F.fmtModel · เงินผ่าน F.fmtBaht / F.fmtAmt · altText ไม่มีทะเบียน/รุ่น
//  - ห้ามคิดยอดใหม่ในไฟล์นี้ (ตัวเลขมาจาก monthTotal / pendingList / morningSummary)
'use strict';
const X = require('./approvalFlex.js');
const F = require('./approvalFormat.js');
const { fmtThaiTime } = require('./dates.js');
const MT = require('./monthTotal.js');
const PL = require('./pendingList.js');
const MS = require('./morningSummary.js');
const { COLOR, PEARL_TONE, ELLIPSIS, txt, row, note, indent, separator, subhead, warnBox, header, realtimeHeader, bubble,
  footer, vGrad, message, branchColor, bodyTone, claimRow } = X.parts;

const CAP_WARN = 'ข้อมูลเกินเพดาน ตัวเลขอาจไม่ครบ';
const LONG_STALE_DAYS = 14;
const hmOf = n => fmtThaiTime(n.toISOString());
const todoOpts = extra => Object.assign({ labelColor: COLOR.notQuoted, valueColor: COLOR.notQuoted }, extra || {});
const badRow = n => row('ตรวจสอบยอด', n + ' คัน', { labelColor: COLOR.warn, valueColor: COLOR.warn });
const moreNote = n => note(ELLIPSIS + 'และอีก ' + n + ' คัน');
// แถวสาขาในใบรวม: ● (สีเข้มของสาขา) ชื่อ ... ค่าขวา
function dotRow(b, name, right, rightColor){
  const c = branchColor(b);
  return { type: 'box', layout: 'baseline', contents: [txt('●', 'sm', c ? c.dot : COLOR.unknownDot, { flex: 0 }),
    txt(name, 'sm', COLOR.ink, { flex: 4, margin: 'sm' }), txt(right, 'sm', rightColor || COLOR.ink, { flex: 5, align: 'end' })] };
}
// ตัวเลขคันตัวใหญ่ (สรุปเช้า · ไม่มี ฿) · โครงเดียวกับ bubble() ของ approvalFlex
function countBubble(head, label, num, rest, hm, t){
  t = t || PEARL_TONE;
  const body = [txt(label, 'xs', COLOR.label, { align: 'center' }), { type: 'box', layout: 'baseline', contents: [{ type: 'filler' },
    txt(String(num), 'xxl', COLOR.money, { weight: 'bold', flex: 0, wrap: false }),
    txt('คัน', 'lg', t.baht, { weight: 'bold', flex: 0, margin: 'sm', wrap: false }), { type: 'filler' }] }];
  if(rest.length) body.push({ type: 'separator', margin: 'md', color: t.line });
  return { type: 'bubble', size: 'mega', header: head,
    body: { type: 'box', layout: 'vertical', paddingAll: 'lg', spacing: 'sm', backgroundColor: t.top, background: vGrad(t.top, t.mid),
      contents: body.concat(rest) },
    footer: footer(hm, t) };
}

// ======================================================================== !ยอดเดือน (MU2)
// r = ผลของ monthTotal.readMonth()
function buildMonthFlex(r, S){
  const hm = hmOf(r.now), R = r.R;
  const a = MT.monthSum(r, 'cur'), p = MT.monthSum(r, 'prev');
  const prevRow = z => row('เดือนก่อน (' + R.prevLabel + ')', F.fmtBaht(z.total, S) + ' (' + z.count + ' คัน)');
  const changeRow = (c, z) => row('เปลี่ยนแปลง', MT.change(c, z, S), { bold: true, valueColor: COLOR.money });

  const rest = [row('อนุมัติ', a.count + ' คัน')].concat(r.hidePrev ? [] : [prevRow(p), changeRow(a, p)]);
  if(a.claim) rest.push(claimRow(a.claim));
  if(a.bad) rest.push(badRow(a.bad));
  rest.push(separator(), subhead('แยกตามสาขา'));
  r.sections.forEach(s => { rest.push(dotRow(s.b, s.branchName, F.fmtBaht(s.cur.total, S))); if(!r.hidePrev) rest.push(indent([note(MT.changeShort(s.cur, s.prev))])); });
  rest.push(txt('ใช้ราคาปัจจุบันของใบ อาจไม่เท่าผลรวมรายวันพอดี', 'xxs', COLOR.label));
  if(r.truncated) rest.push(warnBox(CAP_WARN));
  const bubbles = [bubble(header(R.title, R.curLabel + ' · ' + hm), 'อนุมัติเดือนนี้ รวม ' + r.sections.length + ' สาขา', a.total, rest, hm, S)];

  r.sections.forEach(s => {
    const t = bodyTone(s.b), x = [];
    if(s.cur.claim) x.push(claimRow(s.cur.claim));
    if(s.cur.bad) x.push(badRow(s.cur.bad));
    if(!r.hidePrev) x.push(prevRow(s.prev), changeRow(s.cur, s.prev));
    if(s.truncated) x.push(warnBox(CAP_WARN));
    bubbles.push(bubble(realtimeHeader('สาขา' + s.branchName, R.title + ' · ' + R.curLabel, s.b),
      'อนุมัติเดือนนี้ ' + s.cur.count + ' คัน', s.cur.total, x, hm, S, t));
  });
  return message(MT.monthAlt(r, S), bubbles);
}

// ======================================================================== !ค้าง (MU3 + เจ้าของตอบข้อ 5)
// r = ผลของ pendingList.readPending()
function buildPendingFlex(r, S){
  const hm = hmOf(r.now), a = PL.pendingSum(r);
  const rest = r.sections.map(s => s.count ? dotRow(s.b, s.branchName, s.count + ' คัน · ' + F.fmtBaht(s.total, S))
                                          : dotRow(s.b, s.branchName, 'ไม่มีรถรออนุมัติ', COLOR.label));
  if(a.old) rest.push(row('ค้างเกิน 7 วัน', a.old + ' คัน', todoOpts({ bold: true })));
  if(r.truncated) rest.push(warnBox(CAP_WARN));
  const bubbles = [bubble(header('รถรออนุมัติ', F.fmtDateLong(r.today) + ' · ' + hm),
    'ยอดเสนอรวม ' + r.sections.length + ' สาขา · ' + a.count + ' คัน', a.total, rest, hm, S)];

  r.sections.forEach(s => {
    const t = bodyTone(s.b), x = [];
    if(!s.count) x.push(txt('ไม่มีรถรออนุมัติ', 'sm', COLOR.label, { align: 'center' }));
    else {
      if(s.cars.length) x.push(subhead('เรียงรอนานสุดก่อน — โทรตามคันบนก่อน'));
      const g = PL.splitCars(s.cars);
      const since = c => indent([txt(PL.sinceText(c.inDay, r.today), 'xs', c.inDay === r.today ? COLOR.label : COLOR.notQuoted)]);
      if(g.priced.length){ x.push(subhead('มีราคาแล้ว รอลูกค้าตอบ'));
        g.priced.forEach(c => { x.push(row(F.fmtCar(c) + ' · ' + F.fmtModel(c), F.fmtAmt(c, S), { labelColor: COLOR.ink, lf: 6, vf: 4 })); x.push(since(c)); }); }
      if(g.notQuoted.length){ x.push(subhead('ยังไม่เสนอราคา'));
        g.notQuoted.forEach(c => { x.push(txt(F.fmtCar(c) + ' · ' + F.fmtModel(c), 'sm', COLOR.notQuoted)); x.push(since(c)); }); }
      if(s.more > 0) x.push(moreNote(s.more));
      if(s.cars.length) x.push(separator(t), row('ยอดรวม ' + s.cars.length + ' คัน', F.fmtBaht(PL.shownTotal(s.cars), S),
        { bold: true, labelBold: true, labelColor: COLOR.ink, valueColor: COLOR.money }));
      if(s.old) x.push(warnBox('ค้างเกิน 7 วัน ' + s.old + ' คัน — ควรปิดงานในแอป', COLOR.notQuoted));
    }
    if(s.truncated) x.push(warnBox(CAP_WARN));
    bubbles.push(bubble(realtimeHeader('สาขา' + s.branchName, 'รถรออนุมัติ · ' + hm, s.b), 'ยอดเสนอรวม ' + s.count + ' คัน', s.total, x, hm, S, t));
  });
  return message(PL.pendingAlt(r), bubbles);
}

// ======================================================================== สรุปเช้า (MU4)
// o = { now, today, staleDays, sections: [{ b, branchName, appts, z, stale, apptCars, staleCars }] }
function buildMorningFlex(o){
  const hm = hmOf(o.now), date = F.fmtDateLong(o.today), SL = 'ค้างเกิน ' + o.staleDays + ' วัน', a = MS.morningSum(o);
  const rest = [];
  if(a.overdue) rest.push(row('นัดเลยกำหนด (ยังไม่มา)', a.overdue + ' คัน', { lf: 6, vf: 3 }));
  rest.push(row('งานค้างจากเมื่อวาน', a.carry + ' คัน'));
  if(a.nq) rest.push(row('ยังไม่เสนอราคา', a.nq + ' คัน', todoOpts()));
  if(a.stale) rest.push(row(SL, a.stale + ' คัน', todoOpts()));
  rest.push(separator(), subhead('แยกตามสาขา (นัด · ค้าง · เกิน ' + o.staleDays + ' วัน)'));
  o.sections.forEach(s => rest.push(dotRow(s.b, s.branchName, 'นัด ' + s.appts.length + ' · ค้าง ' + s.z.carry + ' · เกิน ' + s.stale.length)));
  const bubbles = [countBubble(header('สรุปเช้า', date + ' · ' + hm), 'นัดวันนี้ รวม ' + o.sections.length + ' สาขา', a.appts, rest, hm)];

  o.sections.forEach(s => {
    const t = bodyTone(s.b), x = [];
    const plates = (s.apptCars || []).map(F.fmtCar), more = s.appts.length - plates.length;
    x.push(txt(plates.length ? plates.join(' · ') + (more > 0 ? '  ' + ELLIPSIS + 'และอีก ' + more + ' คัน' : '') : 'ไม่มีนัดวันนี้',
      'xs', COLOR.ink, { align: 'center' }));
    x.push(separator(t));
    if(s.z.overdue) x.push(row('นัดเลยกำหนด (ยังไม่มา)', s.z.overdue + ' คัน', { lf: 6, vf: 3 }));
    x.push(row('งานค้างจากเมื่อวาน', s.z.carry + ' คัน', { bold: true }));
    const sub = MS.CARRY_ROWS.filter(([k]) => s.z[k]).map(([k, label]) =>
      row(label, s.z[k] + ' คัน', k === 'nq' ? todoOpts({ size: 'xs' }) : { size: 'xs' }));
    if(sub.length) x.push(indent(sub));
    if(s.stale.length){
      x.push(separator(t), row(SL, s.stale.length + ' คัน', todoOpts({ bold: true, labelBold: true })));
      const cars = s.staleCars || [];
      cars.forEach((c, i) => {
        const st = s.stale[i];
        x.push(row(F.fmtCar(c) + ' · ' + F.fmtModel(c), MS.STALE_STATUS_TH[st.status] + ' ' + st.days + ' วัน',
          { labelColor: COLOR.ink, lf: 6, vf: 4, valueColor: st.days > LONG_STALE_DAYS ? COLOR.notQuoted : COLOR.ink }));
        if(st.unknown) x.push(indent([note('ไม่ทราบวันเข้า')]));
      });
      if(s.stale.length > cars.length) x.push(moreNote(s.stale.length - cars.length));
    }
    if(s.truncated) x.push(warnBox(CAP_WARN));
    bubbles.push(countBubble(realtimeHeader('สาขา' + s.branchName, 'สรุปเช้า · ' + date, s.b), 'นัดวันนี้', s.appts.length, x, hm, t));
  });
  return message(MS.morningAlt(o), bubbles);
}

module.exports = { buildMonthFlex, buildPendingFlex, buildMorningFlex };
