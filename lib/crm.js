// DCE CRM client (crm.edwin.co.in). Set DEMO=1 to run on built-in sample data (no CRM calls).
// DCE CRM answers the same record requests as the old CRM at /api/compat/zoho/v8 (same paths, same field names,
// same response shapes), signed in with a DCE CRM API key (DCE CRM -> Settings -> API key). Things that only
// exist in DCE CRM itself (workflows, custom modules) use its own API (/api/...). Key: bash setcrmkey.sh
const DEMO = process.env.DEMO === '1';
const BASE = () => (process.env.DCE_CRM_URL || 'https://crm.edwin.co.in').trim().replace(/\/+$/, '');
const KEY = () => String(process.env.DCE_CRM_API_KEY || '').trim();
const COMPAT = '/api/compat/zoho/v8';
const RECORD_MODULES = new Set(['Contacts', 'Leads', 'Tasks', 'Calls', 'Accounts', 'Deals']); // modules the record API serves

function why(status, txt) {
  let j = null; try { j = JSON.parse(txt); } catch (_) { /* not json */ }
  const msg = (j && (j.message || j.detail || j.error)) || String(txt || '').slice(0, 200);
  if (status === 401 || status === 403) return 'DCE CRM ne API key nahi maani (DCE CRM > Settings > API key se nayi key banao, phir server par: bash setcrmkey.sh)';
  if (status === 429) return 'DCE CRM ki aaj ki API limit poori ho gayi: ' + msg;
  if (status === 503 && /NOT_SUPPORTED|not available/i.test(txt)) return 'Ye kaam DCE CRM mein abhi nahi hai';
  return `DCE CRM ${status}: ${msg}`;
}

async function http(method, path, body, extra, timeoutMs) {
  if (!KEY()) throw new Error('DCE CRM ka API key server par nahi hai (DCE CRM > Settings > API key, phir server par: bash setcrmkey.sh)');
  let r;
  try {
    r = await fetch(BASE() + path, {
      method,
      headers: { Authorization: `Bearer ${KEY()}`, Accept: 'application/json', 'Content-Type': 'application/json', ...(extra || {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs || 30000),
    });
  } catch (e) { throw new Error('DCE CRM tak nahi pahunch paaye: ' + String((e && e.message) || e).slice(0, 120)); }
  const txt = await r.text();
  if (!r.ok) { const err = new Error(why(r.status, txt)); err.status = r.status; throw err; }
  if (!txt) return {};
  try { return JSON.parse(txt); } catch (_) { throw new Error('DCE CRM ka jawab samajh nahi aaya'); }
}

async function z(method, path, body, headers, timeoutMs) { // record API (old field names)
  if (method !== 'GET') { writeSeq++; if (store) store.dirty = true; } // any write -> the next task read first picks up what changed
  const j = await http(method, COMPAT + path, body, headers, timeoutMs);
  if (method !== 'GET' && Array.isArray(j.data)) { // a write answers per record; a refused record must not look like success
    const bad = j.data.find((d) => d && d.status === 'error');
    if (bad) throw new Error('DCE CRM ne save nahi kiya: ' + (bad.message || bad.code || 'error'));
  }
  return j;
}
const native = (method, path, body) => http(method, '/api' + path, body);

// ---------- demo data ----------
const demoUsers = [{ id: 'u1', full_name: 'Anil Kumar' }, { id: 'u2', full_name: 'Priya Sharma' }, { id: 'u3', full_name: 'Rahul Verma' }];
const demoTasks = [
  { id: 't1', Subject: 'Mailmeteor (edwinincorp.com) - International Conference speaking invitation, expresses interest', Status: 'Not Started', Due_Date: '2026-11-09', Dept_Name: 'All Conferences', Assign_to: 'Raqib Khan', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c1', name: 'Dr. Shabir Ahmad Parah' }, Description: 'Email: shabireltr@gmail.com\nPhone: +919596529991' },
  { id: 't2', Subject: 'Editorial Board Membership application received', Status: 'In Progress', Due_Date: '2026-11-08', Dept_Name: 'Editorial Board Membership', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c2', name: 'Melanie Malone' }, Description: 'Email: melanie@example.com\nPhone: +14155550101' },
  { id: 't3', Subject: 'Send letter of Acceptance letter for paper', Status: 'Not Started', Due_Date: '2026-11-07', Dept_Name: 'Journals Publication', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c3', name: 'Subin Scaria' }, Description: 'Email: subin@example.com\nPhone: +919876543210' },
];
const demoWorkflows = [
  { id: 'w1', name: 'Task Router', module: 'Tasks', active: true, execute_when: { type: 'CREATE' }, last_executed_time: '2026-11-08T06:14:00+05:30', actions_count: null },
  { id: 'w2', name: 'Lead auto ack', module: 'Leads', active: true, execute_when: { type: 'CREATE' }, last_executed_time: '2026-11-08T05:01:00+05:30', actions_count: null },
  { id: 'w3', name: 'Old reminder', module: 'Leads', active: false, execute_when: { type: 'CREATE' }, last_executed_time: null, actions_count: null },
];

// ---------- connection check (no secrets returned) ----------
let statusCache = null;
async function status(fresh) {
  if (DEMO) return { demo: true, configured: false, ok: true, url: BASE(), message: 'DEMO mode: sample data, DCE CRM se nahi judta' };
  if (!KEY()) return { configured: false, ok: false, url: BASE(), message: 'DCE CRM ka API key server par nahi hai' };
  if (!fresh && statusCache && Date.now() - statusCache.at < 60000) return statusCache.v;
  let v;
  try { const j = await z('GET', '/users'); v = { configured: true, ok: true, url: BASE(), message: `DCE CRM juda hai (${(j.users || []).length} users)` }; }
  catch (e) { v = { configured: true, ok: false, url: BASE(), message: String(e.message || e).slice(0, 200) }; }
  statusCache = { at: Date.now(), v };
  return v;
}

// ---------- records ----------
const TASK_FIELDS = 'Subject,Status,Due_Date,Owner,Dept_Name,Priority,Who_Id,What_Id,Description,Assign_to,Followed_By,Created_Time,Modified_Time';
// ALL open tasks (every status except Completed) are kept in memory, not just the newest 2000:
//  - full download of the open tasks: at first start, then every 30 minutes in the background (this also drops tasks deleted in DCE CRM)
//  - in between, at most every 45 s: only the tasks changed since the last look (If-Modified-Since), usually one request
// Pages are fetched ONE at a time (DCE CRM shares a busy server; parallel page requests timed out there).
// The list is also saved to a file (tasks-cache.json next to the portal DB), so after a restart the portal starts
// from it and only asks DCE CRM for what changed, instead of waiting for a full download.
// Writes from this portal mark the store dirty, so the next read picks them up first.
const fs = require('fs'), pathm = require('path');
const FULL_EVERY = 30 * 60000, DELTA_EVERY = 45000, MARGIN = 5 * 60000, MAX_PAGES = 250, PAGE_TIMEOUT = 90000;
const CACHE_FILE = () => process.env.TASKS_CACHE_FILE || pathm.join(pathm.dirname(process.env.DB_FILE || pathm.join(__dirname, '..', 'portal.db')), 'tasks-cache.json');
let store = null; // { map: Map(id -> task), fullAt, syncAt, dirty }
let fullP = null, deltaP = null, writeSeq = 0, savedAt = 0, triedFile = false;
async function pages(pathOf, headers) {
  const all = [];
  for (let n = 1; n <= MAX_PAGES; n++) {
    const j = await z('GET', pathOf(n), null, headers, PAGE_TIMEOUT);
    all.push(...(j.data || []));
    if (!j.info || !j.info.more_records) return all;
  }
  throw new Error(`DCE CRM me ${MAX_PAGES * 200} se zyada records aa rahe hain; list adhoori na rahe isliye ruk gaye`);
}
function saveFile(force) {
  if (!store || (!force && Date.now() - savedAt < 120000)) return;
  savedAt = Date.now();
  try {
    const f = CACHE_FILE(), tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, fullAt: store.fullAt, syncAt: store.syncAt, tasks: [...store.map.values()] }), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (_) { /* the file only speeds up restarts */ }
}
function loadFile() {
  triedFile = true;
  try {
    const j = JSON.parse(fs.readFileSync(CACHE_FILE(), 'utf8'));
    if (j.v !== 1 || !Array.isArray(j.tasks) || Date.now() - j.syncAt > 24 * 3600000) return; // older than a day: download fresh
    const map = new Map(); j.tasks.forEach((t) => keep(map, t));
    store = { map, fullAt: j.fullAt, syncAt: j.syncAt, dirty: false };
  } catch (_) { /* no file yet */ }
}
const keep = (map, t) => { if (t.Status === 'Completed') map.delete(String(t.id)); else map.set(String(t.id), t); };
function fullLoad() {
  if (fullP) return fullP;
  const started = Date.now(), seq = writeSeq;
  fullP = (async () => {
    const crit = encodeURIComponent('(Status:not_equal:Completed)');
    const rows = await pages((n) => `/Tasks/search?criteria=${crit}&fields=${TASK_FIELDS}&per_page=200&page=${n}`);
    const map = new Map(); rows.forEach((t) => keep(map, t));
    // changes made while the download ran are fetched by the next delta (it looks back from the start of this download)
    store = { map, fullAt: started, syncAt: started, dirty: writeSeq !== seq };
    saveFile(true);
  })().finally(() => { fullP = null; });
  return fullP;
}
function deltaLoad() {
  if (deltaP) return deltaP;
  const started = Date.now(), since = new Date(store.syncAt - MARGIN).toISOString();
  store.dirty = false;
  deltaP = (async () => {
    const rows = await pages((n) => `/Tasks?fields=${TASK_FIELDS}&per_page=200&page=${n}&sort_by=Modified_Time&sort_order=desc`, { 'If-Modified-Since': since });
    rows.forEach((t) => keep(store.map, t));
    store.syncAt = Math.max(store.syncAt, started);
    saveFile(false);
  })().catch((e) => { if (store) store.dirty = true; throw e; }).finally(() => { deltaP = null; });
  return deltaP;
}
const newestFirst = (a, b) => String(b.Modified_Time || b.Created_Time || '').localeCompare(String(a.Modified_Time || a.Created_Time || ''));
// stale: true (dashboard only) = answer at once from memory if it is under 10 minutes old, and refresh in the background
async function listTasks({ status: st, dept, q, stale } = {}) {
  let rows;
  if (DEMO) rows = demoTasks.map((t) => ({ ...t }));
  else {
    if (!store && !triedFile) loadFile();
    if (!store) await fullLoad();
    else {
      if (Date.now() - store.fullAt > FULL_EVERY) fullLoad().catch(() => {}); // fresh full copy in the background
      if (store.dirty || Date.now() - store.syncAt > DELTA_EVERY) {
        if (stale && !store.dirty && Date.now() - store.syncAt < 10 * 60000) deltaLoad().catch(() => {});
        else {
          try { await deltaLoad(); } catch (e) { if (Date.now() - store.syncAt > 10 * 60000) throw e; } // DCE CRM slow for a moment: use what is in memory (< 10 min old)
        }
      }
    }
    rows = [...store.map.values()].map((t) => ({ ...t })).sort(newestFirst);
  }
  rows = rows.filter((t) => t.Status !== 'Completed');
  if (st) rows = rows.filter((t) => t.Status === st);
  if (dept) rows = rows.filter((t) => (t.Dept_Name || '') === dept);
  if (q) rows = rows.filter((t) => ((t.Subject || '') + (t.Who_Id?.name || '')).toLowerCase().includes(q.toLowerCase()));
  return rows;
}

async function getContact(id) {
  if (!id) return null;
  if (DEMO) return { Email: 'demo@example.com', Mobile: '+910000000000', Full_Name: 'Demo' };
  const j = await z('GET', `/Contacts/${encodeURIComponent(id)}?fields=Full_Name,Email,Mobile,Phone`);
  return (j.data || [])[0] || null;
}

async function searchContacts(q) {
  q = String(q || '').trim();
  if (DEMO) {
    const all = [{ id: 'c1', Full_Name: 'Dr. Shabir Ahmad Parah', Email: 'shabireltr@gmail.com' }, { id: 'c2', Full_Name: 'Melanie Malone', Email: 'melanie@example.com' }, { id: 'c3', Full_Name: 'Subin Scaria', Email: 'subin@example.com' }];
    return all.filter((c) => !q || (c.Full_Name + c.Email).toLowerCase().includes(q.toLowerCase()));
  }
  const f = 'Full_Name,Email,Mobile';
  const j = q.length >= 2 ? await z('GET', `/Contacts/search?word=${encodeURIComponent(q)}&fields=${f}&per_page=25`)
    : await z('GET', `/Contacts?fields=${f}&per_page=25&sort_by=Modified_Time&sort_order=desc`);
  return j.data || [];
}

async function taskContext(id) { // Customer_Summary + calling scripts of one task (built by DCE CRM); fetched only for tasks that get a draft
  if (DEMO) return null;
  const j = await z('GET', `/Tasks/${encodeURIComponent(id)}?fields=Customer_Summary,Calling_Script_English,Calling_Script_Hindi,Description,Subject`);
  return (j.data || [])[0] || null;
}

// DCE CRM matches the last 10 digits against Mobile and Phone, so +91XXXXXXXXXX, 91XXXXXXXXXX and 0XXXXXXXXXX are all found by one search.
async function searchContactsByPhone(d) {
  if (DEMO) return [];
  const ten = String(d || '').replace(/\D/g, '').slice(-10);
  if (ten.length < 10) return [];
  try {
    const j = await z('GET', `/Contacts/search?phone=${encodeURIComponent(ten)}&fields=Full_Name,Designation,Modified_Time,Email,Account_Name,Mobile,Phone&per_page=20`);
    const seen = new Map();
    for (const c of j.data || []) if (c && c.id && !seen.has(c.id)) seen.set(c.id, c);
    return [...seen.values()];
  } catch (e) { console.warn('[crm] phone search failed: ' + String((e && e.message) || e).slice(0, 140)); return []; }
}

// Every phone-like value of a Contact OR a Lead (a task's Who_Id can point to either). No `fields` filter on purpose: it returns all fields,
// so Mobile, Phone, Home_Phone, Other_Phone... are all seen without guessing which exist in which module.
async function getPersonPhones(id) {
  if (!id) return null;
  if (DEMO) return { module: 'Contacts', name: 'Demo', record: { Mobile: '+910000000000', Phone: '' } };
  for (const m of ['Contacts', 'Leads']) {
    try { const j = await z('GET', `/${m}/${encodeURIComponent(id)}`); const r = (j.data || [])[0]; if (r) return { module: m, name: r.Full_Name || r.Last_Name || '', record: r }; }
    catch (e) { if (e.status === 401 || e.status === 403 || e.status === 429) throw e; /* not in this module: try the next */ }
  }
  return null;
}
async function getContactFull(id) {
  if (DEMO) return { id, Full_Name: ({ c1: 'Dr. Shabir Ahmad Parah', c2: 'Melanie Malone', c3: 'Subin Scaria' })[id] || 'Demo', Email: id + '@example.com', Mobile: '+910000000000', Designation: 'Professor', Country: 'India' };
  const f = 'Full_Name,Email,Mobile,Designation,Department,College_Institute_University_industry_Name,Address_for_Hardcopy,Country,Award_Name,Select_Award';
  const j = await z('GET', `/Contacts/${encodeURIComponent(id)}?fields=${f}`);
  return (j.data || [])[0] || null;
}

async function closeTask(id, note) {
  if (DEMO) { const t = demoTasks.find((x) => x.id === id); if (t) t.Status = 'Completed'; return { ok: true }; }
  const cur = await z('GET', `/Tasks/${encodeURIComponent(id)}?fields=Description`);
  const old = (cur.data?.[0]?.Description) || '';
  const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const desc = `${old}\n\n[Closed via CRM Portal ${stamp}] ${note || ''}`.trim();
  return z('PUT', '/Tasks', { data: [{ id, Status: 'Completed', Description: desc }] });
}

async function addNote(module, id, title, content) {
  if (DEMO) return { ok: true };
  return z('POST', `/${module}/${encodeURIComponent(id)}/Notes`, { data: [{ Note_Title: title, Note_Content: content }] });
}

async function findByEmail(email) {
  if (DEMO) return { module: 'Contacts', id: 'c1', name: 'Demo Contact' };
  for (const m of ['Contacts', 'Leads']) {
    try {
      const j = await z('GET', `/${m}/search?email=${encodeURIComponent(email)}&fields=Full_Name,Email`);
      if (j.data?.[0]) return { module: m, id: j.data[0].id, name: j.data[0].Full_Name };
    } catch (e) { if (e.status === 401 || e.status === 403 || e.status === 429) throw e; /* no result */ }
  }
  return null;
}

// ALL tasks (open or closed) of one Contact/Lead - used to avoid duplicate tasks.
async function tasksOf(module, id) {
  if (DEMO) return demoTasks.filter((t) => t.Who_Id && t.Who_Id.id === id);
  try {
    const j = await z('GET', `/${module}/${encodeURIComponent(id)}/Tasks?fields=Subject,Status,Created_Time&per_page=200`);
    return j.data || [];
  } catch (_) { return null; } // null = could not check
}

async function updateRecord(module, id, fields) {
  if (DEMO) { if (module === 'Tasks') { const t = demoTasks.find((x) => x.id === id); if (t) { Object.assign(t, fields); if (fields.Owner?.id) { const u = demoUsers.find((x) => x.id === fields.Owner.id); if (u) t.Owner = { id: u.id, name: u.full_name }; } } } return { ok: true }; }
  if (!RECORD_MODULES.has(module)) return customUpdate(module, id, fields);
  return z('PUT', `/${module}`, { data: [{ id, ...fields }] });
}

async function createTask(whoModuleId, subject, due, description, extra) {
  if (DEMO) { demoTasks.push({ id: 't' + (demoTasks.length + 1), Subject: subject, Status: 'Not Started', Due_Date: due, Description: description, Dept_Name: (extra && extra.Dept_Name) || '' }); return { ok: true }; }
  return z('POST', '/Tasks', { data: [{ Subject: subject, Due_Date: due, Description: description, Status: 'Not Started', Who_Id: whoModuleId ? { id: whoModuleId } : undefined, ...(extra || {}) }] });
}

async function listUsers() {
  if (DEMO) return demoUsers;
  const j = await z('GET', '/users?type=ActiveUsers');
  return (j.users || []).map((u) => ({ id: u.id, full_name: u.full_name }));
}

// DCE CRM workflow rules, in the shape the Workflow Analysis screen reads. Last run = newest job of the rule.
async function listWorkflows() {
  if (DEMO) return demoWorkflows;
  const rules = await native('GET', '/settings/workflows');
  let jobs = [];
  try { jobs = await native('GET', '/settings/workflows/jobs?limit=500'); } catch (_) { /* last run stays unknown */ }
  const last = new Map();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    const t = j.finishedAt || j.runAt || j.createdAt; if (!j.ruleId || !t) continue;
    if (!last.has(j.ruleId) || new Date(t) > new Date(last.get(j.ruleId))) last.set(j.ruleId, t);
  }
  return (Array.isArray(rules) ? rules : []).map((r) => ({
    id: r.id, name: r.name, module: r.module, active: !!r.active,
    execute_when: { type: [r.triggerType, r.recordAction].filter(Boolean).join(' ') },
    last_executed_time: last.get(r.id) || null,
    actions_count: null, // DCE CRM does not list a rule's actions here: "No actions" is not judged
    failed: r.failed || 0,
  }));
}

module.exports = { DEMO, status, getPersonPhones, taskContext, searchContactsByPhone, getContactFull, searchContacts, listTasks, getContact, closeTask, addNote, findByEmail, tasksOf, updateRecord, createTask, listWorkflows, listUsers };

// ---------- custom modules (DCE CRM's own API): records are { id, name, data: { field: value } } ----------
const norm = (s) => String(s || '').toLowerCase().replace(/^cf_/, '').replace(/[^a-z0-9]/g, '');
function pick(data, name) { // the value of an old field name, whatever the field is called in DCE CRM (Bid_Number, cf_bid_number, bidNumber)
  if (!data) return undefined;
  if (name in data) return data[name];
  const want = norm(name);
  for (const k of Object.keys(data)) if (norm(k) === want) return data[k];
  return undefined;
}
async function customExists(api) {
  try { await native('GET', `/custom-modules/${encodeURIComponent(api)}`); return true; }
  catch (e) { if (e.status === 404 || e.status === 400) return false; throw e; }
}
async function customList(api, pages = 5) {
  const out = [];
  for (let p = 0; p < pages; p++) {
    const j = await native('GET', `/custom/${encodeURIComponent(api)}?sort=createdAt&dir=desc&page=${p}&size=200`);
    out.push(...(j.content || []));
    if (!j.totalPages || p + 1 >= j.totalPages) break;
  }
  return out;
}
async function customUpdate(api, id, fields) {
  const rec = await native('GET', `/custom/${encodeURIComponent(api)}/${encodeURIComponent(id)}`);
  const data = {};
  for (const [name, v] of Object.entries(fields)) { // write to the field the module really has
    const key = Object.keys(rec.data || {}).find((k) => norm(k) === norm(name)) || name;
    data[key] = v;
  }
  return native('PUT', `/custom/${encodeURIComponent(api)}/${encodeURIComponent(id)}`, { data });
}

// GeM tenders (DCE CRM custom module GeM_Tenders, if it exists there)
const GEM_FIELDS = ['Bid_Number', 'Items', 'Quantity', 'Buyer_Department', 'Bid_End_Date', 'EMD_Amount', 'Bid_Score', 'Bid_Status', 'Eligibility', 'Eligibility_Reason', 'Our_Rate', 'Bid_Document_Link', 'GeM_Bid_ID', 'Catalogue_Match'];
async function gemTenders() {
  if (DEMO) return [{ id: 'g1', Bid_Number: 'GEM/2026/B/8269722', Items: 'Register (V2)', Quantity: 9, Buyer_Department: 'Department Of Military Affairs', Bid_End_Date: '2026-11-17', EMD_Amount: 0, Bid_Score: 80, Bid_Status: 'New', Eligibility: 'Eligible', Our_Rate: null }];
  if (!(await customExists('GeM_Tenders'))) throw new Error('DCE CRM mein GeM_Tenders module nahi hai. GeM tenders ab BidCrest (tender.delhicrest.in) mein dekhein.');
  const rows = (await customList('GeM_Tenders')).map((r) => { const o = { id: r.id }; for (const f of GEM_FIELDS) o[f] = pick(r.data, f) ?? null; if (!o.Bid_Number) o.Bid_Number = r.name; return o; });
  return rows.sort((a, b) => String(a.Bid_End_Date || '9').localeCompare(String(b.Bid_End_Date || '9')));
}
module.exports.gemTenders = gemTenders;

module.exports.rawGet = (path) => z('GET', path);

// read-only COQL-style query (used by the proceedings name check and Proceedings Banao)
module.exports.coql = (select_query) => z('POST', '/coql', { select_query });
module.exports._t = { pick, norm, why };
