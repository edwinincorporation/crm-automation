// Proceedings Banao: builds a conference Programme Schedule + Proceedings book.
// Steps: (1) roster from the conference portal, (2) designations from DCE CRM, (3) real abstracts from the care@ mailboxes,
// (4) missing abstracts written by Claude (clearly marked "generated"), (5) Word + PDF output.
// A project keeps its settings and people in SQLite so every step can be repeated and corrected by hand.
const fs = require('fs');
const path = require('path');
const { db, log } = require('./db');
const CRM = require('./crm');
const NC = require('./namecheck');
const PR = require('./proceedings');
const GM = require('./gmail');
const R = require('./procrender');

db.exec(`CREATE TABLE IF NOT EXISTS pb_projects (id INTEGER PRIMARY KEY, name TEXT, conf_id TEXT DEFAULT '', config TEXT, people TEXT DEFAULT '[]', updated TEXT DEFAULT CURRENT_TIMESTAMP)`);

const PRESETS = { maldives51: path.join(__dirname, 'presets', 'maldives51.json') };
const presetList = () => Object.entries(PRESETS).map(([key, f]) => ({ key, name: JSON.parse(fs.readFileSync(f, 'utf8')).name }));
const loadPreset = (k) => JSON.parse(fs.readFileSync(PRESETS[k], 'utf8'));

const BLANK = { orgName: 'Edwin Incorporation', orgCountry: '', assoc: '', confNo: '', confTitle: '', venue: '', dates: '', theme: '', isbn: '[to be assigned]', editor: '', refPrefix: 'EI/XX/IC/2026/', refStart: 1, year: String(new Date().getFullYear()), publisher: [], day1Count: 11, day1Slot: 20, restSlot: 5, start: '10:00', days: [], about: [], mission: [], vision: [], values: [], advisory: [], organizing: [], tech: [], messages: [] };

function create(name, presetKey, user) {
  let cfg = { ...BLANK }, nm = name || 'Naya conference';
  if (presetKey && PRESETS[presetKey]) { const p = loadPreset(presetKey); cfg = { ...BLANK, ...p.config }; nm = name || p.name; }
  const r = db.prepare('INSERT INTO pb_projects(name,config,people) VALUES(?,?,?)').run(nm, JSON.stringify(cfg), '[]');
  log(user, 'procbuild_create', nm);
  return r.lastInsertRowid;
}
const row = (id) => db.prepare('SELECT * FROM pb_projects WHERE id=?').get(id);
function getProject(id) {
  const r = row(id); if (!r) return null;
  return { id: r.id, name: r.name, conf_id: r.conf_id, config: JSON.parse(r.config || '{}'), people: JSON.parse(r.people || '[]'), updated: r.updated };
}
const listProjects = () => db.prepare('SELECT id,name,conf_id,updated,json_array_length(people) AS n FROM pb_projects ORDER BY id DESC').all();
function saveProject(id, patch) {
  const cur = getProject(id); if (!cur) throw new Error('Project nahi mila.');
  const name = patch.name != null ? String(patch.name).slice(0, 120) : cur.name;
  const conf = patch.conf_id != null ? String(patch.conf_id) : cur.conf_id;
  const config = patch.config ? { ...cur.config, ...patch.config } : cur.config;
  const people = Array.isArray(patch.people) ? patch.people : cur.people;
  db.prepare("UPDATE pb_projects SET name=?, conf_id=?, config=?, people=?, updated=CURRENT_TIMESTAMP WHERE id=?").run(name, conf, JSON.stringify(config), JSON.stringify(people), id);
}
const delProject = (id) => db.prepare('DELETE FROM pb_projects WHERE id=?').run(id);

// ---------- designation in the standard format: Post, Department, Institution, City, State, Country ----------
const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
function designationFrom(c, portalFallback) {
  const post = clean(c.Designation);
  let dept = clean(c.Department);
  if (dept && !/^(dept|department|school|faculty|centre|center|institute|division)/i.test(dept) && !/department|dept/i.test(dept)) dept = 'Department of ' + dept;
  const inst = clean(c.University_College_Name) || clean(c.Organisation_Name) || clean(c.Name_of_College_Org) || clean(c.Account_Name && (c.Account_Name.name || c.Account_Name));
  const city = clean(c.Mailing_City), state = clean(c.Mailing_State);
  const country = clean(c.Country) || clean(c.Mailing_Country) || 'India';
  const parts = []; const seen = new Set();
  for (const x of [post, dept, inst, city, state, country]) { const k = x.toLowerCase(); if (x && !seen.has(k)) { seen.add(k); parts.push(x); } }
  const complete = !!(post && inst);
  const text = parts.join(', ');
  return { text: complete ? text : (portalFallback ? clean(portalFallback) : text), complete };
}
async function crmContacts(emails) {
  const out = new Map(); if (CRM.DEMO) return out;
  const list = [...new Set(emails.filter(Boolean))];
  const FULL = 'Full_Name, Email, Designation, Department, University_College_Name, Organisation_Name, Name_of_College_Org, Account_Name, Mailing_City, Mailing_State, Country';
  const MIN = 'Full_Name, Email, Designation, Department, Organisation_Name, Account_Name';
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40).map((e) => "'" + e.replace(/'/g, "\\'") + "'").join(',');
    let j;
    try { j = await CRM.coql(`select ${FULL} from Contacts where Email in (${chunk}) limit 200`); }
    catch (e) { j = await CRM.coql(`select ${MIN} from Contacts where Email in (${chunk}) limit 200`); }
    for (const c of j.data || []) { const k = clean(c.Email).toLowerCase(); if (k && !out.has(k)) out.set(k, c); }
  }
  return out;
}

// ---------- step 1+2: roster ----------
const pick = (o, ...keys) => { for (const k of keys) if (o[k] != null && String(o[k]).trim() !== '') return String(o[k]).trim(); return ''; };
async function buildRoster(job, id, conf, opts) {
  const proj = getProject(id);
  job.status = 'running'; job.step = 'Portal se delegates la raha hai'; job.total = 3; job.done = 0;
  const j = await NC.portalGet(`/api/proofcheck/conferences/${encodeURIComponent(conf)}/delegates`);
  const byKey = new Map();
  for (const d of j.delegates || []) {
    const name = clean(d.name); if (!name) continue;
    const email = clean(d.email).toLowerCase();
    const key = email || NC.normName(name);
    const paid = Math.max(parseFloat(d.fee_paid) || 0, parseFloat(d.paid_all) || 0);
    const cur = byKey.get(key) || { name, email, paid: 0, fee: 0, types: new Set(), title: '', designation: '', abstract: '', keywords: '' };
    cur.paid = Math.max(cur.paid, paid); cur.fee = Math.max(cur.fee, parseFloat(d.fee_total) || 0);
    if (d.type) cur.types.add(String(d.type));
    cur.title = cur.title || pick(d, 'paper_title', 'abstract_title', 'lecture_title', 'title_of_paper', 'presentation_title', 'title');
    cur.designation = cur.designation || pick(d, 'designation', 'position', 'job_title');
    cur.institution = cur.institution || pick(d, 'institution', 'organisation', 'organization', 'university', 'affiliation');
    cur.abstract = cur.abstract || pick(d, 'abstract', 'abstract_text');
    cur.keywords = cur.keywords || pick(d, 'keywords');
    byKey.set(key, cur);
  }
  let all = [...byKey.values()].map((p) => ({ ...p, types: [...p.types] }));
  const isPaid = (p) => p.paid > 0 || (opts.includeNoFee && p.fee === 0);
  if (opts.onlyPresenters) { const withPaper = all.filter((p) => p.title || p.types.some((t) => /present|speaker|author|oral|paper|poster/i.test(t))); if (withPaper.length) all = withPaper; }
  if (!all.length) throw new Error('Portal se koi delegate nahi mila.');
  job.done = 1; job.step = 'DCE CRM se designation la raha hai';
  let crm = new Map(), crmError = '';
  try { crm = await crmContacts(all.map((p) => p.email)); } catch (e) { crmError = e.message; }
  job.done = 2; job.step = 'List bana raha hai';
  const old = new Map((proj.people || []).map((p) => [p.email || NC.normName(p.name), p]));
  const people = all.map((p, i) => {
    const prev = old.get(p.email || NC.normName(p.name)) || {};
    const c = crm.get(p.email);
    const des = c ? designationFrom(c, p.designation || p.institution) : { text: clean(p.designation && p.institution ? p.designation + ', ' + p.institution : p.designation || p.institution), complete: false };
    return {
      id: p.email || 'n' + i, name: p.name, email: p.email, paid: isPaid(p), include: prev.include !== undefined ? prev.include : true,
      designation: prev.designation_edited ? prev.designation : des.text, designation_edited: !!prev.designation_edited, designation_ok: !!(prev.designation_edited || des.complete), crm_found: !!c,
      title: prev.title_edited ? prev.title : (prev.title || p.title || ''), title_edited: !!prev.title_edited,
      abstract: prev.abstract || p.abstract || '', keywords: prev.keywords || p.keywords || '', abstract_source: prev.abstract ? prev.abstract_source : (p.abstract ? 'portal' : ''), types: p.types
    };
  });
  saveProject(id, { conf_id: String(conf), people });
  job.result = { people: people.length, paid: people.filter((p) => p.paid).length, crm_found: people.filter((p) => p.crm_found).length, designation_incomplete: people.filter((p) => !p.designation_ok).length, with_abstract: people.filter((p) => p.abstract).length, crm_error: crmError };
  job.done = 3; job.status = 'done'; job.step = 'Ho gaya';
}

// ---------- step 3: real abstracts from the mailboxes ----------
function heuristicParse(text) {
  const t = String(text || '').replace(/\r/g, '');
  // the word "Abstract" must start a line ("Abstract:", "ABSTRACT", "Abstract -"), so "please find my abstract." is not taken as the start
  const re = /(?:^|\n)[ \t]*abstract[ \t]*[:：\-–—]?[ \t]*/gi;
  let m = null, abstract = '';
  for (let x; (x = re.exec(t)); ) {
    const rest = t.slice(x.index + x[0].length);
    const end = rest.search(/\n[ \t]*(?:key\s?words?|index terms|introduction|1[.)]?\s+introduction|references)\b/i);
    const body = (end >= 0 ? rest.slice(0, end) : rest.slice(0, 3500)).replace(/\s*\n\s*/g, ' ').trim();
    if (body.split(/\s+/).length >= 60) { m = x; abstract = body; break; }
  }
  if (!m) return null;
  const kw = (t.match(/key\s?words?\s*[:：\-–—]?\s*([^\n]{5,250})/i) || [])[1] || '';
  const before = t.slice(0, m.index).split('\n').map((x) => x.trim()).filter((x) => x.length > 12 && x.length < 260 && !/^(title|name|author|abstract|dear|subject|from|to|date|email|designation|please|kindly|regards|thanks)/i.test(x));
  const tl = t.match(/title\s*(?:of\s*(?:the\s*)?(?:paper|abstract|presentation))?\s*[:：\-–]\s*([^\n]{8,250})/i);
  return { title: tl ? tl[1].trim() : before[before.length - 1] || '', abstract, keywords: kw.trim() };
}
async function claudeParse(text, subject) {
  const out = PR.parseJson(await PR.claude('You extract an abstract from an e-mail or document sent by a conference author. Output ONLY one JSON object: {"is_abstract":true|false,"title":"","abstract":"","keywords":""}. Copy the abstract text exactly as written (fix only line breaks). If the text is not an abstract (it is a registration form, payment proof, certificate request, etc.) set is_abstract false and leave the rest empty. Never invent text.', `Subject: ${subject}\n\n${String(text).slice(0, 7000)}`, 2500));
  return out && out.is_abstract && String(out.abstract || '').split(/\s+/).length >= 60 ? out : null;
}
async function findAbstracts(job, id) {
  const proj = getProject(id); const people = proj.people;
  job.status = 'running'; job.step = 'Gmail me abstract dhoondh raha hai (kuch minute lagte hain)'; job.total = 2; job.done = 0;
  const targets = people.filter((p) => p.include && p.email && !p.abstract);
  if (!targets.length) { job.result = { searched: 0, found: 0, note: 'Sabke paas pehle se abstract hai.' }; job.status = 'done'; return; }
  const mails = await GM.findAbstractMails(targets.map((p) => p.email), (d, t) => { job.step = `Gmail me abstract dhoondh raha hai (${d}/${t})`; });
  job.step = 'Mile hue mails padh raha hai'; job.done = 1;
  let found = 0, viaClaude = 0;
  const useClaude = !!process.env.ANTHROPIC_API_KEY;
  const work = targets.filter((p) => mails.has(p.email));
  await PR.pool(work, 3, async (p) => {
    const list = mails.get(p.email).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    for (const k of list) {
      let r = null;
      if (useClaude) { try { r = await claudeParse(k.text, k.subject); if (r) viaClaude++; } catch (e) { r = null; } }
      if (!r) r = heuristicParse(k.text);
      if (r && r.abstract) {
        p.abstract = r.abstract; p.keywords = p.keywords || r.keywords || ''; p.abstract_source = 'gmail';
        if (!p.title && r.title) p.title = r.title.replace(/^["“]|["”]$/g, '').trim();
        p.abstract_note = `${k.mailbox} | ${k.subject} | ${String(k.date).slice(0, 10)}`; found++; break;
      }
    }
  });
  saveProject(id, { people });
  job.result = { searched: targets.length, mails_found_for: work.length, found, used_claude: useClaude, ...((mails.skippedMailboxes || []).length ? { skipped_note: 'Ye mailbox nahi khuli (login fail), baaki me dhoondha: ' + mails.skippedMailboxes.map((x) => x.split(':')[0]).join(', ') } : {}) };
  job.done = 2; job.status = 'done'; job.step = 'Ho gaya';
}

// ---------- step 4: Claude writes the missing abstracts (marked as generated) ----------
const GEN_SYSTEM = `You write sample abstracts for a conference proceedings when the author has not sent one. For each person you get designation and (maybe) a paper title. Write a plausible, careful ABSTRACT in formal academic English for a presentation by that person in their own field.
Rules: 150-200 words, one paragraph, no headings, no references, no statistics or study numbers (no invented data, sample sizes or results), no claims of specific experiments; write it as a conceptual / review / perspective paper. If a title is given keep it; if not, write a title of 8-18 words in title case. Give 5 keywords separated by commas. Output ONLY one JSON object: {"items":[{"id":"...","title":"...","abstract":"...","keywords":"..."}]}`;
async function generateAbstracts(job, id) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('Claude API key set nahi hai. Server par "bash setclaudekey.sh" chalao.');
  const proj = getProject(id); const people = proj.people;
  const todo = people.filter((p) => p.include && !String(p.abstract || '').trim());
  job.status = 'running'; job.total = Math.max(1, Math.ceil(todo.length / 6)); job.done = 0; job.step = `Claude ${todo.length} abstract bana raha hai`;
  const batches = []; for (let i = 0; i < todo.length; i += 6) batches.push(todo.slice(i, i + 6));
  let made = 0, failed = 0;
  await PR.pool(batches, 3, async (b) => {
    try {
      const out = PR.parseJson(await PR.claude(GEN_SYSTEM, JSON.stringify(b.map((p) => ({ id: p.id, designation: p.designation, title: p.title || '' }))), 7000));
      for (const it of out.items || []) { const p = b.find((x) => x.id === it.id); if (!p || !it.abstract) continue; p.abstract = String(it.abstract).trim(); p.keywords = String(it.keywords || '').trim(); if (!p.title) p.title = String(it.title || '').trim(); p.abstract_source = 'generated'; made++; }
    } catch (e) { failed += b.length; }
    job.done++;
  });
  saveProject(id, { people });
  job.result = { needed: todo.length, written: made, failed };
  job.status = 'done'; job.step = 'Ho gaya';
}

// ---------- step 5: output ----------
const files = new Map(); // jobId -> { name -> {buf, type} }
async function buildFiles(job, id, what) {
  const proj = getProject(id);
  job.status = 'running'; job.step = 'Word aur PDF bana raha hai'; job.total = 1; job.done = 0;
  const chosen = proj.people.filter((p) => p.include);
  if (!chosen.length) throw new Error('Koi delegate select nahi hai.');
  const missing = chosen.filter((p) => !String(p.abstract || '').trim() || !String(p.title || '').trim());
  if (what.includes('proceedings') && missing.length) throw new Error(`${missing.length} delegates ka abstract ya title khaali hai (jaise ${missing.slice(0, 3).map((p) => p.name).join(', ')}). Pehle "Missing abstracts banao" chalao ya khud bharo.`);
  const slug = (proj.config.confTitle || proj.name || 'conference').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '');
  const out = await R.renderAll(proj.config, chosen.map((p) => ({ ...p })), what);
  const f = {};
  if (out.proceedings) { f[`${slug}_Proceedings.docx`] = { buf: out.proceedings.docx, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }; f[`${slug}_Proceedings.pdf`] = { buf: out.proceedings.pdf, type: 'application/pdf' }; }
  if (out.programme) { f[`${slug}_Programme_Schedule.docx`] = { buf: out.programme.docx, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }; f[`${slug}_Programme_Schedule.pdf`] = { buf: out.programme.pdf, type: 'application/pdf' }; }
  files.set(job.id, f);
  for (const [k, v] of files) if (k !== job.id && Date.now() - (v._at || 0) > 3 * 3600e3) files.delete(k);
  f._at = Date.now();
  const nonLatin = chosen.filter((p) => /[^\u0000-ÿ‐-™]/.test([p.name, p.title, p.designation, p.abstract].join(' '))).map((p) => p.name);
  const src = { gmail: 0, portal: 0, generated: 0, other: 0 }; chosen.forEach((p) => { src[src[p.abstract_source] !== undefined ? p.abstract_source : 'other']++; });
  job.result = { people: out.count, files: Object.entries(f).filter(([k]) => k !== '_at').map(([name, v]) => ({ name, kb: Math.round(v.buf.length / 1024) })), refs: { first: out.refs[0] && out.refs[0].ref, last: out.refs[out.refs.length - 1] && out.refs[out.refs.length - 1].ref }, sources: src, pdf_non_latin: nonLatin };
  job.done = 1; job.status = 'done'; job.step = 'Ho gaya';
}

// ---------- jobs ----------
function start(kind, id, args = {}) {
  const proj = getProject(id); if (!proj) throw new Error('Project nahi mila.');
  const job = PR.newJob(kind + ': ' + proj.name, 0);
  const run = kind === 'roster' ? () => buildRoster(job, id, args.conf || proj.conf_id, args)
    : kind === 'gmail' ? () => findAbstracts(job, id)
    : kind === 'generate' ? () => generateAbstracts(job, id)
    : () => buildFiles(job, id, args.what || ['proceedings', 'programme']);
  if (kind === 'roster' && !(args.conf || proj.conf_id)) throw new Error('Conference chuno.');
  run().catch((e) => { job.status = 'error'; job.error = e.message; });
  return job;
}
const getFile = (jobId, name) => (files.get(jobId) || {})[name];

module.exports = { presetList, loadPreset, create, getProject, listProjects, saveProject, delProject, start, getFile, designationFrom, heuristicParse };
