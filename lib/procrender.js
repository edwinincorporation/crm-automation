// Proceedings + Programme Schedule renderer (pure: no database, no network).
// Input : cfg (conference settings, see presets/maldives51.json) and people[] = [{ name, designation, title, abstract, keywords, paid }]
// Output: { proceedings: {docx, pdf}, programme: {docx, pdf}, refs } as Buffers.
// Word (.docx) is built with "docx"; PDF is drawn with pdfkit (built-in fonts, so no font files are needed on the server).
const PDFDocument = require('pdfkit');
const D = require('docx');

const NAVY = '1F3A6B', MAROON = '8B1A1A', TOCHEAD = '1F4E79';

// ---------- helpers ----------
const refOf = (cfg, i) => `${cfg.refPrefix || 'REF/'}${Number(cfg.refStart || 1) + i}`;
const WIN = new Set([...'–—‘’“”•…€™']);
function win(s) { // built-in PDF fonts only know Latin-1 + a few punctuation marks: fold everything else
  return String(s == null ? '' : s).replace(/ /g, ' ').split('').map((ch) => {
    if (ch.charCodeAt(0) < 256 || WIN.has(ch)) return ch;
    const f = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    return f && f.charCodeAt(0) < 256 ? f : '?';
  }).join('');
}
const list = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => String(x).trim()).filter(Boolean);
function numberPeople(people) { // paid first (keeping portal order), then the rest
  const paid = people.filter((p) => p.paid), rest = people.filter((p) => !p.paid);
  return [...paid, ...rest].map((p, i) => ({ ...p, no: i + 1 }));
}
function timeAdd(hhmm, mins) {
  const [h, m] = String(hhmm || '10:00').split(':').map(Number), t = h * 60 + m + mins;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
function planProgramme(cfg, ppl) { // Day 1 = first N (paid) people with long slots, the rest are spread over the other days
  const day1 = ppl.slice(0, Number(cfg.day1Count) || 0), rest = ppl.slice(day1.length);
  const days = list(cfg.days).length ? list(cfg.days) : ['Day 1', 'Day 2', 'Day 3'];
  const out = [];
  const mk = (arr, slot, label, date) => { let t = cfg.start || '10:00'; return { label, date, rows: arr.map((p) => { const r = { time: `${t} – ${timeAdd(t, slot)}`, p }; t = timeAdd(t, slot); return r; }) }; };
  out.push(mk(day1, Number(cfg.day1Slot) || 20, 'Day 1', days[0]));
  const others = Math.max(1, days.length - 1), per = Math.ceil(rest.length / others);
  for (let d = 0; d < others; d++) out.push(mk(rest.slice(d * per, (d + 1) * per), Number(cfg.restSlot) || 5, 'Day ' + (d + 2), days[d + 1] || ''));
  return out;
}

// =====================================================================================================
// PDF
// =====================================================================================================
const PW = 595.28, PH = 841.89, M = { l: 70, r: 70, t: 80, b: 70 };
function pdfBuild(drawFn) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: M.t, bottom: M.b, left: M.l, right: M.r }, bufferPages: true, autoFirstPage: false, info: { Producer: 'CRM Management Portal' } });
    const bufs = []; doc.on('data', (b) => bufs.push(b)); doc.on('end', () => resolve(Buffer.concat(bufs))); doc.on('error', reject);
    try { drawFn(doc); doc.end(); } catch (e) { reject(e); }
  });
}
const W = (doc) => doc.page.width - M.l - M.r;
function center(doc, text, o = {}) { doc.font(o.font || 'Times-Bold').fontSize(o.size || 14).fillColor(o.color || '#000').text(win(text), M.l, doc.y, { width: W(doc), align: 'center', lineGap: o.gap || 2 }); if (o.after) doc.moveDown(o.after); }
function heading(doc, text, color = '#' + NAVY) { center(doc, text, { size: 15, color, after: 0.2 }); const y = doc.y + 2; doc.moveTo(M.l, y).lineTo(PW - M.r, y).lineWidth(1.5).strokeColor('#' + MAROON).stroke(); doc.y = y + 12; doc.x = M.l; }
function para(doc, text, o = {}) { doc.font(o.font || 'Times-Roman').fontSize(o.size || 11).fillColor(o.color || '#000').text(win(text), o.x || M.l, doc.y, { width: o.width || W(doc), align: o.align || 'justify', lineGap: o.gap == null ? 2 : o.gap, indent: o.indent || 0 }); if (o.after !== 0) doc.moveDown(o.after == null ? 0.5 : o.after); }

function pdfProceedings(cfg, ppl, pageMap) {
  const abstractStart = { idx: null };
  return pdfBuild((doc) => {
    // ---- cover
    doc.addPage();
    doc.rect(0, 0, PW, PH).fill('#F7F3EA'); doc.rect(25, 25, PW - 50, PH - 50).lineWidth(3).strokeColor('#' + NAVY).stroke(); doc.rect(33, 33, PW - 66, PH - 66).lineWidth(1).strokeColor('#' + MAROON).stroke();
    doc.y = 130; center(doc, 'CONFERENCE PROCEEDINGS', { size: 30, color: '#' + NAVY, after: 1.2 });
    center(doc, `${cfg.confNo || ''} INTERNATIONAL CONFERENCE`.trim(), { size: 20, color: '#' + MAROON, after: 0.6 });
    center(doc, cfg.dates || '', { font: 'Times-Roman', size: 16, after: 0.2 });
    center(doc, cfg.venue || '', { font: 'Times-Roman', size: 14, after: 2 });
    center(doc, '“' + (cfg.theme || '') + '”', { font: 'Times-BoldItalic', size: 17, color: '#' + NAVY, after: 3 });
    center(doc, 'Editor: ' + (cfg.editor || ''), { font: 'Times-Roman', size: 12, after: 0.3 });
    center(doc, 'ISBN: ' + (cfg.isbn || ''), { font: 'Times-Roman', size: 12, after: 5 });
    center(doc, (cfg.orgName || '').toUpperCase(), { size: 18, color: '#' + NAVY, after: 0.2 });
    center(doc, cfg.assoc || '', { font: 'Times-Italic', size: 12 });
    // ---- copyright
    doc.addPage(); doc.y = 150;
    center(doc, 'Proceedings of the ' + (cfg.confTitle || ''), { size: 14, after: 0.4 }); center(doc, cfg.dates + ' | ' + cfg.venue, { font: 'Times-Roman', size: 12, after: 1 });
    center(doc, 'Theme: “' + (cfg.theme || '') + '”', { size: 13, color: '#' + MAROON, after: 1 });
    para(doc, `${cfg.orgName || ''} policy is to use papers that are natural, renewable and recyclable products and made from wood grown in sustainable forests. All rights reserved. No part of this publication may be reproduced without the written permission of the publisher. The abstracts are the views of the respective authors.`, { align: 'center', size: 10.5, after: 1.2 });
    list(cfg.publisher).forEach((l, i) => center(doc, l, { font: i === 0 ? 'Times-Bold' : 'Times-Roman', size: 11 }));
    // ---- messages
    for (const m of cfg.messages || []) {
      doc.addPage(); doc.y = M.t;
      for (const b of list(m.body)) para(doc, b, { size: 11.5, after: 0.7 });
      doc.moveDown(1.2); [m.name, ...(m.lines || [])].forEach((l, i) => doc.font(i ? 'Times-Roman' : 'Times-Bold').fontSize(11.5).text(win(l), M.l, doc.y, { width: W(doc), align: 'right' }));
    }
    // ---- committees
    const committee = (title, names, cols) => {
      doc.addPage(); doc.y = M.t; heading(doc, title);
      const colW = W(doc) / cols - 10; let n = 0; const startY = doc.y; const per = Math.ceil(names.length / cols);
      for (let c = 0; c < cols; c++) { doc.y = startY; for (const nm of names.slice(c * per, (c + 1) * per)) { n++; if (doc.y > PH - M.b - 12) { doc.addPage(); doc.y = M.t; } doc.font('Times-Roman').fontSize(cols > 1 ? 10 : 9.5).text(win(`${n}.  ${nm}`), M.l + c * (colW + 20), doc.y, { width: colW, lineGap: 1 }); doc.moveDown(0.15); } }
    };
    const adv = list(cfg.advisory), org = list(cfg.organizing), tech = list(cfg.tech);
    if (adv.length) committee('ADVISORY COMMITTEE', adv, 1);
    if (org.length) committee('ORGANIZING COMMITTEE', org, 1);
    if (tech.length) committee('TECHNICAL SUPPORT TEAM', tech, 2);
    // ---- about / vision
    if (list(cfg.about).length) { doc.addPage(); doc.y = M.t; heading(doc, (cfg.orgName + ', ' + cfg.orgCountry).toUpperCase()); list(cfg.about).forEach((a) => para(doc, a)); if (list(cfg.mission).length) { para(doc, 'Mission:', { font: 'Times-Bold', after: 0.2 }); list(cfg.mission).forEach((a) => para(doc, a)); } }
    if (list(cfg.vision).length || (cfg.values || []).length) { doc.addPage(); doc.y = M.t; para(doc, 'Vision:', { font: 'Times-Bold', after: 0.2 }); list(cfg.vision).forEach((a) => para(doc, a)); if ((cfg.values || []).length) { para(doc, 'Values:', { font: 'Times-Bold', after: 0.2 }); for (const v of cfg.values) { doc.font('Times-Bold').fontSize(11).text(win('•  ' + v.k + ': '), M.l + 14, doc.y, { continued: true, width: W(doc) - 14 }).font('Times-Roman').text(win(v.v), { align: 'justify' }); doc.moveDown(0.4); } } }
    // ---- TOC
    doc.addPage(); doc.y = M.t; heading(doc, 'TABLE OF CONTENTS');
    const cw = [28, 112, 190, 105, 36]; const x0 = M.l - 10; const drawRow = (cells, head, y) => {
      let x = x0; const h = head ? 18 : Math.max(...cells.map((t, i) => doc.font('Times-Roman').fontSize(8.5).heightOfString(win(t), { width: cw[i] - 6 }))) + 6;
      if (head) doc.rect(x0, y, cw.reduce((a, b) => a + b, 0), h).fill('#' + TOCHEAD);
      cells.forEach((t, i) => { doc.font(head ? 'Helvetica-Bold' : 'Times-Roman').fontSize(head ? 8.5 : 8.5).fillColor(head ? '#fff' : '#000').text(win(t), x + 3, y + (head ? 5 : 3), { width: cw[i] - 6, lineBreak: !head }); x += cw[i]; });
      if (!head) doc.moveTo(x0, y + h).lineTo(x0 + cw.reduce((a, b) => a + b, 0), y + h).lineWidth(0.4).strokeColor('#bbb').stroke();
      return h;
    };
    let y = doc.y; y += drawRow(['S. No.', 'Reference No.', 'Title', 'Client Name', 'Page No.'], true, y);
    ppl.forEach((p, i) => {
      const cells = [String(p.no), refOf(cfg, i), p.title, p.name, String(pageMap[i] || '')];
      const hh = Math.max(...cells.map((t, k) => doc.font('Times-Roman').fontSize(8.5).heightOfString(win(t), { width: cw[k] - 6 }))) + 6;
      if (y + hh > PH - M.b) { doc.addPage(); y = M.t; y += drawRow(['S. No.', 'Reference No.', 'Title', 'Client Name', 'Page No.'], true, y); }
      y += drawRow(cells, false, y);
    });
    // ---- abstracts
    doc.addPage(); abstractStart.idx = doc.bufferedPageRange().count - 1; doc.y = M.t;
    ppl.forEach((p, i) => {
      const need = 120; if (doc.y > PH - M.b - need) { doc.addPage(); doc.y = M.t; }
      const abs = String(p.abstract || '').trim();
      pageMap.__cur = pageMap.__cur || {}; pageMap.__cur[i] = doc.bufferedPageRange().count - 1 - abstractStart.idx + 1;
      doc.font('Times-Bold').fontSize(10).fillColor('#' + MAROON).text(win(`Reference No.: ${refOf(cfg, i)}`), M.l, doc.y, { width: W(doc) });
      doc.font('Times-Bold').fontSize(12).fillColor('#' + NAVY).text(win(p.title || ''), M.l, doc.y + 2, { width: W(doc), align: 'left' });
      doc.font('Times-Bold').fontSize(10.5).fillColor('#000').text(win(p.name || ''), M.l, doc.y + 3, { width: W(doc), continued: false });
      doc.font('Times-Italic').fontSize(9.5).text(win(p.designation || ''), M.l, doc.y, { width: W(doc) });
      doc.moveDown(0.4); doc.font('Times-Roman').fontSize(10.5).text(win('Abstract: ' + abs), M.l, doc.y, { width: W(doc), align: 'justify', lineGap: 1.5 });
      if (p.keywords) { doc.moveDown(0.25); doc.font('Times-Bold').fontSize(10).text(win('Keywords: '), M.l, doc.y, { continued: true, width: W(doc) }).font('Times-Italic').text(win(p.keywords)); }
      doc.moveDown(1.1);
    });
    // ---- header / footer on every page (after layout, so we know the page count)
    const total = doc.bufferedPageRange().count;
    for (let i = 1; i < total; i++) {
      doc.switchToPage(i); const oldB = doc.page.margins.bottom; doc.page.margins.bottom = 0; // allow writing inside the bottom margin
      if (i >= abstractStart.idx) {
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#' + NAVY).text(win(`${(cfg.confTitle || '').toUpperCase()} | ${(cfg.orgCountry || '').toUpperCase()} | ${(cfg.dates || '').toUpperCase()}`), M.l, 40, { width: W(doc), align: 'center', lineBreak: false });
        doc.moveTo(M.l, 54).lineTo(PW - M.r, 54).lineWidth(0.8).strokeColor('#' + MAROON).stroke();
        doc.font('Helvetica').fontSize(8).fillColor('#444').text(win('ISBN: ' + (cfg.isbn || '')), M.l, PH - 45, { width: W(doc) / 2, align: 'left', lineBreak: false });
        doc.text(`${i - abstractStart.idx + 1} | Page`, M.l + W(doc) / 2, PH - 45, { width: W(doc) / 2, align: 'right', lineBreak: false });
      } else {
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#' + NAVY).text(win((cfg.orgName || '').toUpperCase()), M.l, 40, { width: W(doc), align: 'center', lineBreak: false });
        doc.moveTo(M.l, 54).lineTo(PW - M.r, 54).lineWidth(0.8).strokeColor('#C9A227').stroke();
        doc.font('Helvetica').fontSize(8).fillColor('#444').text(win(`CONFERENCE PROCEEDINGS • ${cfg.year || ''}  |  ${cfg.dates || ''} | ${cfg.venue || ''}`), M.l, PH - 45, { width: W(doc), align: 'center', lineBreak: false });
      }
      doc.page.margins.bottom = oldB;
    }
  }).then((buf) => ({ buf, cur: pageMap.__cur }));
}

async function pdfProceedingsTwoPass(cfg, ppl) {
  const map = {}; await pdfProceedings(cfg, ppl, map); // pass 1: find the page of each abstract
  const final = {}; Object.assign(final, map.__cur);
  const r = await pdfProceedings(cfg, ppl, final);
  return r.buf;
}

function pdfProgramme(cfg, plan) {
  return pdfBuild((doc) => {
    doc.addPage(); doc.y = 120;
    center(doc, (cfg.orgName || '').toUpperCase(), { size: 16, color: '#' + NAVY, after: 0.3 }); center(doc, cfg.assoc || '', { font: 'Times-Italic', size: 11, after: 2 });
    center(doc, `${cfg.confTitle || ''}`.toUpperCase(), { size: 20, color: '#' + MAROON, after: 0.4 }); center(doc, 'PROGRAMME SCHEDULE', { size: 18, color: '#' + NAVY, after: 1 });
    center(doc, cfg.dates || '', { font: 'Times-Roman', size: 14, after: 0.2 }); center(doc, cfg.venue || '', { font: 'Times-Roman', size: 13, after: 1.5 });
    center(doc, '“' + (cfg.theme || '') + '”', { font: 'Times-BoldItalic', size: 14, color: '#' + NAVY });
    const cw = [34, 78, 175, 208]; const x0 = M.l - 20; const total = cw.reduce((a, b) => a + b, 0);
    const row = (cells, head, y) => { const h = head ? 18 : Math.max(...cells.map((t, i) => doc.font('Times-Roman').fontSize(8.5).heightOfString(win(t), { width: cw[i] - 6 }))) + 6; if (head) doc.rect(x0, y, total, h).fill('#' + TOCHEAD); let x = x0; cells.forEach((t, i) => { doc.font(head ? 'Helvetica-Bold' : i === 2 ? 'Times-Bold' : 'Times-Roman').fontSize(8.5).fillColor(head ? '#fff' : '#000').text(win(t), x + 3, y + (head ? 5 : 3), { width: cw[i] - 6, lineBreak: !head }); x += cw[i]; }); if (!head) doc.moveTo(x0, y + h).lineTo(x0 + total, y + h).lineWidth(0.4).strokeColor('#bbb').stroke(); return h; };
    for (const day of plan) {
      doc.addPage(); doc.y = M.t - 20; heading(doc, `${day.label.toUpperCase()} — ${day.date}`.toUpperCase()); let y = doc.y; const hd = ['S. No.', 'Time', 'Presenter', 'Designation and lecture title'];
      y += row(hd, true, y);
      for (const r of day.rows) { const cells = [String(r.p.no), r.time, r.p.name, `${r.p.designation || ''}\n${r.p.title ? 'Title: ' + r.p.title : ''}`.trim()]; const hh = Math.max(...cells.map((t, i) => doc.font('Times-Roman').fontSize(8.5).heightOfString(win(t), { width: cw[i] - 6 }))) + 6; if (y + hh > PH - M.b) { doc.addPage(); y = M.t - 20; y += row(hd, true, y); } y += row(cells, false, y); }
    }
    const total2 = doc.bufferedPageRange().count;
    for (let i = 0; i < total2; i++) { doc.switchToPage(i); const ob = doc.page.margins.bottom; doc.page.margins.bottom = 0; doc.font('Helvetica').fontSize(8).fillColor('#444').text(win(`${cfg.confTitle || ''} | ${cfg.venue || ''} | ${cfg.dates || ''}   —   Page ${i + 1} of ${total2}`), M.l, PH - 40, { width: W(doc), align: 'center', lineBreak: false }); doc.page.margins.bottom = ob; }
  });
}

// =====================================================================================================
// Word (.docx)
// =====================================================================================================
const T = (text, o = {}) => new D.TextRun({ text: String(text == null ? '' : text), font: o.font || 'Times New Roman', size: Math.round((o.size || 11) * 2), bold: !!o.bold, italics: !!o.italics, color: o.color });
const Pa = (runs, o = {}) => new D.Paragraph({ children: Array.isArray(runs) ? runs : [runs], alignment: o.align || D.AlignmentType.JUSTIFIED, spacing: { after: o.after == null ? 120 : o.after, before: o.before || 0 }, pageBreakBefore: !!o.pb, keepNext: !!o.keepNext, border: o.border, indent: o.indent });
const Txt = (text, o = {}) => Pa(T(text, o), o);
const rule = { bottom: { style: D.BorderStyle.SINGLE, size: 12, color: MAROON, space: 2 } };
const H = (text, pb = true) => Pa(T(text, { size: 15, bold: true, color: NAVY, font: 'Arial' }), { align: D.AlignmentType.CENTER, border: rule, after: 200, pb });
const none = { style: D.BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
const cell = (children, w, o = {}) => new D.TableCell({ children, width: { size: w, type: D.WidthType.DXA }, shading: o.fill ? { type: D.ShadingType.CLEAR, fill: o.fill, color: 'auto' } : undefined, margins: { top: 50, bottom: 50, left: 70, right: 70 }, borders: o.borders });
const bmId = (i) => 'abs' + i;

function docxProceedings(cfg, ppl) {
  const sec = (children, extra = {}) => ({ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1300, bottom: 1100, left: 1300, right: 1300, header: 500, footer: 500 }, ...(extra.page || {}) }, type: D.SectionType.NEXT_PAGE }, headers: extra.headers, footers: extra.footers, children });
  const frontHdr = { default: new D.Header({ children: [Pa(T((cfg.orgName || '').toUpperCase(), { size: 8, bold: true, color: NAVY, font: 'Arial' }), { align: D.AlignmentType.CENTER, after: 0, border: { bottom: { style: D.BorderStyle.SINGLE, size: 8, color: 'C9A227', space: 2 } } })] }) };
  const frontFtr = { default: new D.Footer({ children: [Pa(T(`CONFERENCE PROCEEDINGS • ${cfg.year || ''}  |  ${cfg.dates || ''} | ${cfg.venue || ''}`, { size: 8, color: '444444', font: 'Arial' }), { align: D.AlignmentType.CENTER, after: 0 })] }) };
  const absHdr = { default: new D.Header({ children: [Pa(T(`${(cfg.confTitle || '').toUpperCase()} | ${(cfg.orgCountry || '').toUpperCase()} | ${(cfg.dates || '').toUpperCase()}`, { size: 8, bold: true, color: NAVY, font: 'Arial' }), { align: D.AlignmentType.CENTER, after: 0, border: { bottom: { style: D.BorderStyle.SINGLE, size: 8, color: MAROON, space: 2 } } })] }) };
  const absFtr = { default: new D.Footer({ children: [Pa([T('ISBN: ' + (cfg.isbn || '') + '\t\t', { size: 8, color: '444444', font: 'Arial' }), new D.TextRun({ children: [D.PageNumber.CURRENT, ' | Page'], font: 'Arial', size: 16, color: '444444' })], { align: D.AlignmentType.LEFT, after: 0 })] }) };

  const cover = [
    Pa(T('', {}), { after: 2200 }), Txt('CONFERENCE PROCEEDINGS', { size: 30, bold: true, color: NAVY, font: 'Arial', align: D.AlignmentType.CENTER, after: 300 }),
    Txt(`${cfg.confNo || ''} INTERNATIONAL CONFERENCE`.trim(), { size: 20, bold: true, color: MAROON, font: 'Arial', align: D.AlignmentType.CENTER, after: 200 }),
    Txt(cfg.dates || '', { size: 16, align: D.AlignmentType.CENTER, after: 80 }), Txt(cfg.venue || '', { size: 14, align: D.AlignmentType.CENTER, after: 500 }),
    Txt('“' + (cfg.theme || '') + '”', { size: 17, bold: true, italics: true, color: NAVY, align: D.AlignmentType.CENTER, after: 700 }),
    Txt('Editor: ' + (cfg.editor || ''), { size: 12, align: D.AlignmentType.CENTER, after: 80 }), Txt('ISBN: ' + (cfg.isbn || ''), { size: 12, align: D.AlignmentType.CENTER, after: 1200 }),
    Txt((cfg.orgName || '').toUpperCase(), { size: 18, bold: true, color: NAVY, font: 'Arial', align: D.AlignmentType.CENTER, after: 60 }), Txt(cfg.assoc || '', { size: 12, italics: true, align: D.AlignmentType.CENTER })
  ];
  const copy = [
    Pa(T(''), { after: 1800, pb: true }), Txt('Proceedings of the ' + (cfg.confTitle || ''), { size: 14, bold: true, align: D.AlignmentType.CENTER, after: 80 }), Txt(`${cfg.dates} | ${cfg.venue}`, { size: 12, align: D.AlignmentType.CENTER, after: 200 }),
    Txt('Theme: “' + (cfg.theme || '') + '”', { size: 13, bold: true, color: MAROON, align: D.AlignmentType.CENTER, after: 200 }),
    Txt(`${cfg.orgName || ''} policy is to use papers that are natural, renewable and recyclable products and made from wood grown in sustainable forests. All rights reserved. No part of this publication may be reproduced without the written permission of the publisher. The abstracts are the views of the respective authors.`, { size: 10.5, align: D.AlignmentType.CENTER, after: 240 }),
    ...list(cfg.publisher).map((l, i) => Txt(l, { size: 11, bold: i === 0, align: D.AlignmentType.CENTER, after: 40 }))
  ];
  const msgs = [];
  (cfg.messages || []).forEach((m, k) => {
    list(m.body).forEach((b, i) => msgs.push(Pa(T(b, { size: 11.5 }), { pb: i === 0 && true })));
    [m.name, ...(m.lines || [])].forEach((l, i) => msgs.push(Pa(T(l, { size: 11.5, bold: i === 0 }), { align: D.AlignmentType.RIGHT, after: 0, before: i === 0 ? 300 : 0 })));
  });
  const names = (arr, cols) => { const per = Math.ceil(arr.length / cols); const colW = Math.floor(9300 / cols); let n = 0; const cells = []; for (let c = 0; c < cols; c++) cells.push(cell(arr.slice(c * per, (c + 1) * per).map((nm) => { n++; return Pa(T(`${n}.  ${nm}`, { size: cols > 1 ? 10.5 : 10 }), { after: 50, align: D.AlignmentType.LEFT }); }), colW, { borders: noBorders })); return new D.Table({ rows: [new D.TableRow({ children: cells })], width: { size: 9300, type: D.WidthType.DXA }, columnWidths: Array(cols).fill(colW), borders: noBorders }); };
  const adv = list(cfg.advisory), org = list(cfg.organizing), tech = list(cfg.tech);
  const front = [...cover, ...copy, ...msgs];
  if (adv.length) front.push(H('ADVISORY COMMITTEE'), names(adv, 1));
  if (org.length) front.push(H('ORGANIZING COMMITTEE'), names(org, 1));
  if (tech.length) front.push(H('TECHNICAL SUPPORT TEAM'), names(tech, 2));
  if (list(cfg.about).length) { front.push(H((cfg.orgName + ', ' + cfg.orgCountry).toUpperCase())); list(cfg.about).forEach((a) => front.push(Txt(a))); if (list(cfg.mission).length) { front.push(Txt('Mission:', { bold: true, after: 40 })); list(cfg.mission).forEach((a) => front.push(Txt(a))); } }
  if (list(cfg.vision).length || (cfg.values || []).length) { front.push(Pa(T('Vision:', { bold: true }), { pb: true, after: 40 })); list(cfg.vision).forEach((a) => front.push(Txt(a))); if ((cfg.values || []).length) { front.push(Txt('Values:', { bold: true, after: 40 })); (cfg.values || []).forEach((v) => front.push(Pa([T('•  '), T(v.k + ': ', { bold: true }), T(v.v)], { indent: { left: 400 } }))); } }
  // TOC: page numbers are Word PAGEREF fields (Word fills them in when the file is opened and fields are updated)
  const tw = [600, 2300, 3600, 2000, 800];
  const trow = (cs, head) => new D.TableRow({ tableHeader: !!head, cantSplit: true, children: cs.map((c, i) => cell([Pa(c, { align: D.AlignmentType.LEFT, after: 0 })], tw[i], { fill: head ? TOCHEAD : undefined })) });
  const toc = [H('TABLE OF CONTENTS'), new D.Table({ width: { size: 9300, type: D.WidthType.DXA }, columnWidths: tw, rows: [trow(['S. No.', 'Reference No.', 'Title', 'Client Name', 'Page No.'].map((h) => T(h, { size: 9, bold: true, color: 'FFFFFF', font: 'Arial' })), true), ...ppl.map((p, i) => trow([T(p.no, { size: 9 }), T(refOf(cfg, i), { size: 9 }), T(p.title, { size: 9 }), T(p.name, { size: 9 }), new D.PageReference(bmId(i), { fallback: '' })], false))] })];
  const abs = [];
  ppl.forEach((p, i) => {
    abs.push(Pa([new D.Bookmark({ id: bmId(i), children: [T(`Reference No.: ${refOf(cfg, i)}`, { size: 10, bold: true, color: MAROON })] })], { align: D.AlignmentType.LEFT, after: 20, keepNext: true }));
    abs.push(Pa(T(p.title || '', { size: 12, bold: true, color: NAVY }), { align: D.AlignmentType.LEFT, after: 20, keepNext: true }));
    abs.push(Pa(T(p.name || '', { size: 10.5, bold: true }), { align: D.AlignmentType.LEFT, after: 0, keepNext: true }));
    abs.push(Pa(T(p.designation || '', { size: 9.5, italics: true }), { align: D.AlignmentType.LEFT, after: 80, keepNext: true }));
    abs.push(Pa([T('Abstract: ', { size: 10.5, bold: true }), T(String(p.abstract || '').trim(), { size: 10.5 })], { after: 60 }));
    if (p.keywords) abs.push(Pa([T('Keywords: ', { size: 10, bold: true }), T(p.keywords, { size: 10, italics: true })], { after: 260 })); else abs.push(Pa(T(''), { after: 200 }));
  });
  const doc = new D.Document({
    creator: cfg.orgName || 'Edwin Incorporation', title: 'Proceedings of the ' + (cfg.confTitle || ''), features: { updateFields: true },
    styles: { default: { document: { run: { font: 'Times New Roman', size: 22 } } } },
    sections: [sec(front, { headers: frontHdr, footers: frontFtr }), sec(toc, { headers: frontHdr, footers: frontFtr }), sec(abs, { headers: absHdr, footers: absFtr, page: { pageNumbers: { start: 1 } } })]
  });
  return D.Packer.toBuffer(doc);
}

function docxProgramme(cfg, plan) {
  const tw = [650, 1400, 2900, 4350];
  const row = (cs, head) => new D.TableRow({ tableHeader: !!head, cantSplit: true, children: cs.map((c, i) => cell(Array.isArray(c) ? c : [Pa(c, { align: D.AlignmentType.LEFT, after: 0 })], tw[i], { fill: head ? TOCHEAD : undefined })) });
  const first = [Pa(T(''), { after: 1500 }), Txt((cfg.orgName || '').toUpperCase(), { size: 16, bold: true, color: NAVY, font: 'Arial', align: D.AlignmentType.CENTER }), Txt(cfg.assoc || '', { size: 11, italics: true, align: D.AlignmentType.CENTER, after: 400 }),
    Txt((cfg.confTitle || '').toUpperCase(), { size: 20, bold: true, color: MAROON, font: 'Arial', align: D.AlignmentType.CENTER, after: 100 }), Txt('PROGRAMME SCHEDULE', { size: 18, bold: true, color: NAVY, font: 'Arial', align: D.AlignmentType.CENTER, after: 300 }),
    Txt(cfg.dates || '', { size: 14, align: D.AlignmentType.CENTER, after: 80 }), Txt(cfg.venue || '', { size: 13, align: D.AlignmentType.CENTER, after: 300 }), Txt('“' + (cfg.theme || '') + '”', { size: 14, bold: true, italics: true, color: NAVY, align: D.AlignmentType.CENTER })];
  const body = [];
  for (const day of plan) {
    body.push(H(`${day.label} — ${day.date}`.toUpperCase()));
    body.push(new D.Table({ width: { size: 9300, type: D.WidthType.DXA }, columnWidths: tw, rows: [row(['S. No.', 'Time', 'Presenter', 'Designation and lecture title'].map((h) => T(h, { size: 9, bold: true, color: 'FFFFFF', font: 'Arial' })), true),
      ...day.rows.map((r) => row([T(r.p.no, { size: 9 }), T(r.time, { size: 9 }), T(r.p.name, { size: 9.5, bold: true }), [Pa(T(r.p.designation || '', { size: 9 }), { align: D.AlignmentType.LEFT, after: 20 }), ...(r.p.title ? [Pa(T('Title: ' + r.p.title, { size: 9, italics: true }), { align: D.AlignmentType.LEFT, after: 0 })] : [])]], false))] }));
  }
  const ftr = { default: new D.Footer({ children: [Pa(new D.TextRun({ children: [`${cfg.confTitle || ''} | ${cfg.venue || ''} | ${cfg.dates || ''}   —   Page `, D.PageNumber.CURRENT, ' of ', D.PageNumber.TOTAL_PAGES], font: 'Arial', size: 16, color: '444444' }), { align: D.AlignmentType.CENTER, after: 0 })] }) };
  const doc = new D.Document({ creator: cfg.orgName || 'Edwin Incorporation', title: 'Programme Schedule', styles: { default: { document: { run: { font: 'Times New Roman', size: 22 } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1200, bottom: 1100, left: 1300, right: 1300 } } }, footers: ftr, children: [...first, ...body] }] });
  return D.Packer.toBuffer(doc);
}

// =====================================================================================================
async function renderAll(cfg, peopleIn, what = ['proceedings', 'programme']) {
  const ppl = numberPeople(peopleIn).map((p) => ({ ...p, title: String(p.title || '').trim(), abstract: String(p.abstract || '').trim() }));
  const out = { count: ppl.length, refs: ppl.map((p, i) => ({ no: p.no, ref: refOf(cfg, i), name: p.name })) };
  if (what.includes('proceedings')) out.proceedings = { docx: await docxProceedings(cfg, ppl), pdf: await pdfProceedingsTwoPass(cfg, ppl) };
  if (what.includes('programme')) { const plan = planProgramme(cfg, ppl); out.programme = { docx: await docxProgramme(cfg, plan), pdf: await pdfProgramme(cfg, plan) }; }
  return out;
}

module.exports = { renderAll, numberPeople, planProgramme, refOf, win };
