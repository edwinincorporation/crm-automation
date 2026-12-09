// Paid delegates' names: are they spelt correctly in the proceedings? Cross-checked with Zoho CRM.
// Sources: the Application Portal "Export" CSV of a conference (names, e-mail, fee), the Zoho CRM Contacts (by e-mail)
// and the proceedings PDF. No AI is used here: it is plain matching, so the answer is the same every time.
const zoho = require('./zoho');
const P = require('./proceedings');

const TITLES = new Set(['dr', 'prof', 'professor', 'mr', 'mrs', 'ms', 'miss', 'mx', 'shri', 'shree', 'smt', 'sri', 'er', 'engr', 'ar', 'adv', 'rev', 'capt', 'col', 'sir', 'madam', 'madame', 'late', 'fr', 'sr']);

const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
function tokensOf(s) { // [{n: normalised, o: original}] without titles / punctuation
  return fold(s).replace(/[._]/g, '. ').split(/[\s,;:()\[\]{}"'“”‘’|/\\\-–—]+/).map((o) => ({ o: o.replace(/[^\p{L}\p{N}]/gu, ''), n: o.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') })).filter((t) => t.n && !TITLES.has(t.n));
}
const normName = (s) => tokensOf(s).map((t) => t.n).join(' ');

function lev(a, b, max) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v); if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
const similar = (a, b) => { const m = Math.max(a.length, b.length) || 1; return 1 - lev(a, b, Math.ceil(m * 0.3)) / m; };

// ---------- CSV ----------
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some((x) => x !== '')) rows.push(row); }
  return rows;
}
const num = (v) => { const n = parseFloat(String(v || '').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : 0; };

function readPortalCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV khali hai ya padh nahi payi.');
  const head = rows[0].map((h) => h.trim()), low = head.map((h) => h.toLowerCase());
  const find = (...res) => { for (const re of res) { const i = low.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  const iName = find(/^(full[ _]?)?name$/, /(candidate|delegate|participant|author)[ _]?name/, /^name\b/, /name/);
  const iMail = find(/^e-?mail$/, /e-?mail/);
  const iReg = find(/reg(istration)?[ _.]?(no|number|id)/, /^reg/);
  const iType = find(/^type$/, /role/, /category/);
  const iPaid = find(/amount[ _]?paid/, /paid[ _]?amount/, /^paid$/, /total[ _]?paid/, /received/, /collected/, /^paid/);
  const iDue = find(/due|balance|pending|outstanding/);
  const iFee = find(/total[ _]?fee/, /^fee/, /fee[ _]?amount/, /^amount$/, /fee/);
  if (iName < 0) throw new Error('CSV me naam ka column nahi mila. Columns: ' + head.join(' | '));
  if (iPaid < 0 && !(iDue >= 0 && iFee >= 0)) throw new Error('CSV me paid / fee ka column nahi mila. Columns: ' + head.join(' | '));
  const people = new Map(); let total = 0;
  for (const r of rows.slice(1)) {
    const name = (r[iName] || '').trim(); if (!name) continue; total++;
    const email = iMail >= 0 ? (r[iMail] || '').trim().toLowerCase() : '';
    const paid = iPaid >= 0 ? num(r[iPaid]) : Math.max(0, num(r[iFee]) - num(r[iDue]));
    const key = email || normName(name);
    const p = people.get(key) || { name, email, regs: [], types: new Set(), paid: 0 };
    p.paid = Math.max(p.paid, paid); if (iReg >= 0 && r[iReg]) p.regs.push(r[iReg].trim()); if (iType >= 0 && r[iType]) p.types.add(r[iType].trim());
    people.set(key, p);
  }
  const all = [...people.values()].map((p) => ({ ...p, types: [...p.types] }));
  return { columns: { name: head[iName], email: iMail >= 0 ? head[iMail] : null, paid: iPaid >= 0 ? head[iPaid] : `${head[iFee]} - ${head[iDue]}` }, rows: total, people: all, paid: all.filter((p) => p.paid > 0) };
}

// ---------- Application Portal API (read-only feed on the conference portal) ----------
const PORTAL = () => String(process.env.PORTAL_URL || 'https://conferenceportal.delhicrestenterprise.com').replace(/\/+$/, '');
async function portalGet(path) {
  if (!process.env.PROOFCHECK_TOKEN) throw new Error('Portal token set nahi hai. Server par "bash setproofkey.sh" chalao.');
  const r = await fetch(PORTAL() + path, { headers: { 'x-proofcheck-token': process.env.PROOFCHECK_TOKEN }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? 'Portal token galat hai (setproofkey.sh dobara chalao).' : `Portal se jawab nahi aaya (${r.status}): ${j.error || ''}`);
  return j;
}
const portalConferences = () => portalGet('/api/proofcheck/conferences');
async function portalPeople(confId, includeNoFee) {
  const j = await portalGet(`/api/proofcheck/conferences/${encodeURIComponent(confId)}/delegates`);
  const people = new Map();
  for (const d of j.delegates || []) {
    const name = String(d.name || '').trim(); if (!name) continue;
    const email = String(d.email || '').trim().toLowerCase();
    const paid = Math.max(num(d.fee_paid), num(d.paid_all));
    const key = email || normName(name);
    const p = people.get(key) || { name, email, regs: [], types: new Set(), paid: 0, fee: 0 };
    p.paid = Math.max(p.paid, paid); p.fee = Math.max(p.fee, num(d.fee_total));
    if (d.reg_no) p.regs.push(d.reg_no); if (d.type) p.types.add(d.type);
    people.set(key, p);
  }
  const all = [...people.values()].map((p) => ({ ...p, types: [...p.types] }));
  const paid = all.filter((p) => p.paid > 0 || (includeNoFee && p.fee === 0));
  return { columns: { name: 'Portal API', email: 'Portal API', paid: 'fee_paid / paid_all' + (includeNoFee ? ' (+ No Fee)' : '') }, rows: (j.delegates || []).length, people: all, paid };
}

// ---------- Zoho CRM ----------
async function crmNames(emails) {
  const out = new Map();
  if (zoho.DEMO) return out;
  const list = [...new Set(emails.filter(Boolean))];
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40).map((e) => "'" + e.replace(/'/g, "\\'") + "'").join(',');
    const j = await zoho.coql(`select Full_Name, Email from Contacts where Email in (${chunk}) limit 200`).catch((e) => { throw new Error('Zoho CRM se naam nahi aaye: ' + e.message); });
    for (const c of j.data || []) { const k = String(c.Email || '').toLowerCase(); if (!out.has(k)) out.set(k, new Set()); if (c.Full_Name) out.get(k).add(c.Full_Name); }
  }
  return out;
}

// ---------- proceedings index ----------
function indexPages(pages) {
  return pages.map((p) => { const toks = tokensOf(p.text); return { n: p.n, toks, flat: ' ' + toks.map((t) => t.n).join(' ') + ' ' }; });
}
function findInBook(idx, name) {
  const toks = tokensOf(name), norm = toks.map((t) => t.n).join(' ');
  if (!norm) return { status: 'skip' };
  const exact = idx.filter((pg) => pg.flat.includes(' ' + norm + ' '));
  if (exact.length) return { status: 'ok', pages: exact.map((p) => p.n) };
  // same words in another order (surname first) or with an initial moved
  const sortedKey = [...toks.map((t) => t.n)].sort().join(' ');
  const k = toks.length, first = toks[0].n, last = toks[k - 1].n;
  let best = null;
  for (const pg of idx) {
    const t = pg.toks;
    for (let i = 0; i < t.length; i++) {
      for (const w of [k, k + 1, k - 1]) {
        if (w < 1 || i + w > t.length) continue;
        const seg = t.slice(i, i + w), segN = seg.map((x) => x.n);
        // cheap filter: some word must be close to the first or last word of the name
        if (!segN.some((x) => lev(x, last, 2) <= 2 || lev(x, first, 2) <= 2)) continue;
        const joined = segN.join(' ');
        let score = similar(joined, norm);
        let kind = 'spelling';
        if ([...segN].sort().join(' ') === sortedKey) { score = 1; kind = 'order'; }
        if (!best || score > best.score) best = { score, kind, found: seg.map((x) => x.o).join(' '), page: pg.n };
      }
    }
  }
  if (best && best.score >= 0.8) return { status: best.kind === 'order' ? 'order' : 'spelling', found: best.found, pages: [best.page], score: Math.round(best.score * 100) };
  return { status: 'missing' };
}

// ---------- job ----------
async function run(job, pdfBuf, source, filename) {
  try {
    job.status = 'running'; job.step = source.conf ? 'Portal se paid delegates la raha hai' : 'CSV padh raha hai';
    const csv = source.conf ? await portalPeople(source.conf, source.includeNoFee) : readPortalCsv(source.csv);
    if (!csv.paid.length) throw new Error(`${csv.people.length} log mile par kisi ka paid amount 0 se zyada nahi (paid: ${csv.columns.paid}).`);
    job.step = 'Proceedings PDF padh raha hai';
    const book = await P.readPdf(pdfBuf);
    const idx = indexPages(book.pages);
    job.step = 'Zoho CRM se naam la raha hai'; job.total = 3; job.done = 1;
    let crm = new Map(), crmError = null;
    try { crm = await crmNames(csv.paid.map((p) => p.email)); } catch (e) { crmError = e.message; }
    job.step = 'Naam match kar raha hai'; job.done = 2;
    const rows = csv.paid.map((p) => {
      const inBook = findInBook(idx, p.name);
      const crmList = p.email && crm.has(p.email) ? [...crm.get(p.email)] : [];
      const normP = normName(p.name);
      let crmState = 'nahi_mila';
      if (crmError) crmState = 'error';
      else if (crmList.length) crmState = crmList.some((n) => normName(n) === normP) ? 'same' : 'different';
      return { name: p.name, email: p.email, regs: p.regs, types: p.types, paid: p.paid, crm: crmList, crm_state: crmState, book: inBook };
    });
    const count = (f) => rows.filter(f).length;
    job.result = {
      kind: 'names', file: filename, pages: book.pages.length, csv: { rows: csv.rows, people: csv.people.length, paid: csv.paid.length, columns: csv.columns }, crm_error: crmError,
      summary: { paid: rows.length, ok: count((r) => r.book.status === 'ok'), spelling: count((r) => r.book.status === 'spelling'), order: count((r) => r.book.status === 'order'), missing: count((r) => r.book.status === 'missing'),
        crm_same: count((r) => r.crm_state === 'same'), crm_different: count((r) => r.crm_state === 'different'), crm_missing: count((r) => r.crm_state === 'nahi_mila') },
      rows
    };
    job.done = 3; job.status = 'done'; job.step = 'Ho gaya';
  } catch (e) { job.status = 'error'; job.error = e.message; }
}

function start(pdfBuf, source, filename) {
  const job = P.newJob(filename, pdfBuf.length);
  run(job, pdfBuf, source, filename);
  return job;
}

module.exports = { portalGet, start, portalConferences, readPortalCsv, normName, findInBook, indexPages, parseCsv };
