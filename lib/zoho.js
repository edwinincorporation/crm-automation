// Zoho CRM client. Set DEMO=1 to run on built-in sample data (no Zoho calls).
const DEMO = process.env.DEMO === '1';
const ACCOUNTS = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in';
const API = process.env.ZOHO_API_URL || 'https://www.zohoapis.in';

let token = null, tokenExp = 0;

async function accessToken() {
  if (token && Date.now() < tokenExp) return token;
  const p = new URLSearchParams({
    refresh_token: process.env.ZOHO_REFRESH_TOKEN,
    client_id: process.env.ZOHO_CLIENT_ID,
    client_secret: process.env.ZOHO_CLIENT_SECRET,
    grant_type: 'refresh_token',
  });
  const r = await fetch(`${ACCOUNTS}/oauth/v2/token`, { method: 'POST', body: p });
  const j = await r.json();
  if (!j.access_token) throw new Error('Zoho auth failed: ' + JSON.stringify(j));
  token = j.access_token; tokenExp = Date.now() + (j.expires_in - 120) * 1000;
  return token;
}

let taskCache = null; // { at, p }: the task download is shared for a short time so parallel screens/timers do not each re-download it
async function z(method, path, body) {
  if (method !== 'GET') taskCache = null; // any write -> next read is fresh
  const t = await accessToken();
  const r = await fetch(`${API}/crm/v8${path}`, {
    method,
    headers: { Authorization: `Zoho-oauthtoken ${t}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  if (!txt) return {};
  const j = JSON.parse(txt);
  if (!r.ok) throw new Error(`Zoho ${r.status}: ${txt.slice(0, 300)}`);
  return j;
}

// ---------- demo data ----------
const demoUsers = [{ id: 'u1', full_name: 'Anil Kumar' }, { id: 'u2', full_name: 'Priya Sharma' }, { id: 'u3', full_name: 'Rahul Verma' }];
const demoTasks = [
  { id: 't1', Subject: 'Mailmeteor (edwinincorp.com) - International Conference speaking invitation, expresses interest', Status: 'Not Started', Due_Date: '2026-11-09', Dept_Name: 'All Conferences', Assign_to: 'Raqib Khan', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c1', name: 'Dr. Shabir Ahmad Parah' }, Description: 'Email: shabireltr@gmail.com\nPhone: +919596529991' },
  { id: 't2', Subject: 'Editorial Board Membership application received', Status: 'In Progress', Due_Date: '2026-11-08', Dept_Name: 'Editorial Board Membership', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c2', name: 'Melanie Malone' }, Description: 'Email: melanie@example.com\nPhone: +14155550101' },
  { id: 't3', Subject: 'Send letter of Acceptance letter for paper', Status: 'Not Started', Due_Date: '2026-11-07', Dept_Name: 'Journals Publication', Owner: { name: 'Edwin Incorporation' }, Who_Id: { id: 'c3', name: 'Subin Scaria' }, Description: 'Email: subin@example.com\nPhone: +919876543210' },
];
const demoWorkflows = [
  { id: 'w1', name: 'Task Router', module: { api_name: 'Tasks' }, status: { active: true }, execute_when: { type: 'create' }, last_executed_time: '2026-11-08T06:14:00+05:30', actions: [{ type: 'function' }] },
  { id: 'w2', name: 'Lead auto ack', module: { api_name: 'Leads' }, status: { active: true }, execute_when: { type: 'create' }, last_executed_time: '2026-11-08T05:01:00+05:30', actions: [{ type: 'email_notifications' }] },
  { id: 'w3', name: 'Old reminder', module: { api_name: 'Leads' }, status: { active: false }, execute_when: { type: 'create' }, last_executed_time: null, actions: [] },
  { id: 'w4', name: 'Lead auto ack copy', module: { api_name: 'Leads' }, status: { active: true }, execute_when: { type: 'create' }, last_executed_time: null, actions: [{ type: 'email_notifications' }] },
];

// ---------- API ----------
async function listTasks({ status, dept, q } = {}) {
  let rows;
  if (DEMO) rows = demoTasks.map((t) => ({ ...t }));
  else {
    if (!taskCache || Date.now() - taskCache.at > 45000) {
      const p = (async () => {
        const all = [];
        for (let page = 1; page <= 10; page++) {
          const j = await z('GET', `/Tasks?fields=Subject,Status,Due_Date,Owner,Dept_Name,Priority,Who_Id,What_Id,Description,Assign_to,Followed_By,Created_Time&per_page=200&page=${page}&sort_by=Modified_Time&sort_order=desc`);
          all.push(...(j.data || []));
          if (!j.info || !j.info.more_records) break;
        }
        return all;
      })();
      taskCache = { at: Date.now(), p };
      p.catch(() => { if (taskCache && taskCache.p === p) taskCache = null; });
    }
    rows = (await taskCache.p).map((t) => ({ ...t }));
  }
  rows = rows.filter((t) => t.Status !== 'Completed');
  if (status) rows = rows.filter((t) => t.Status === status);
  if (dept) rows = rows.filter((t) => (t.Dept_Name || '') === dept);
  if (q) rows = rows.filter((t) => ((t.Subject || '') + (t.Who_Id?.name || '')).toLowerCase().includes(q.toLowerCase()));
  return rows;
}

async function getContact(id) {
  if (!id) return null;
  if (DEMO) return { Email: 'demo@example.com', Mobile: '+910000000000', Full_Name: 'Demo' };
  const j = await z('GET', `/Contacts/${id}?fields=Full_Name,Email,Mobile,Phone`);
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

async function taskContext(id) { // Customer_Summary + calling scripts of one task (built by Zoho); fetched only for tasks that get a draft
  if (DEMO) return null;
  const j = await z('GET', `/Tasks/${id}?fields=Customer_Summary,Calling_Script_English,Calling_Script_Hindi,Description,Subject`);
  return (j.data || [])[0] || null;
}
// Zoho's phone search matches the stored text, so a number saved as +91XXXXXXXXXX, 91XXXXXXXXXX or 0XXXXXXXXXX is NOT found by the bare 10 digits.
// Search every common way the number may be stored, merge by id, and log (not hide) real errors.
async function searchContactsByPhone(d) {
  if (DEMO) return [];
  const ten = String(d || '').replace(/\D/g, '').slice(-10);
  if (ten.length < 10) return [];
  const variants = [ten, '+91' + ten, '91' + ten, '0' + ten];
  const lists = await Promise.all(variants.map(async (v) => {
    try { const j = await z('GET', `/Contacts/search?phone=${encodeURIComponent(v)}&fields=Full_Name,Designation,Modified_Time,Email,Account_Name&per_page=20`); return j.data || []; }
    catch (e) { const m = String((e && e.message) || e); if (!/204|no content|not found|NO_CONTENT/i.test(m)) console.warn('[zoho] phone search failed (' + v.slice(0, 3) + '...): ' + m.slice(0, 140)); return []; } // no match = empty
  }));
  const seen = new Map();
  for (const l of lists) for (const c of l) if (c && c.id && !seen.has(c.id)) seen.set(c.id, c);
  return [...seen.values()];
}

// Every phone-like value of a Contact OR a Lead (a task's Who_Id can point to either). No `fields` filter on purpose: it returns all fields,
// so Mobile, Phone, Home_Phone, Other_Phone... are all seen without guessing which exist in which module.
async function getPersonPhones(id) {
  if (!id) return null;
  if (DEMO) return { module: 'Contacts', name: 'Demo', record: { Mobile: '+910000000000', Phone: '' } };
  for (const m of ['Contacts', 'Leads']) {
    try { const j = await z('GET', `/${m}/${id}`); const r = (j.data || [])[0]; if (r) return { module: m, name: r.Full_Name || r.Last_Name || '', record: r }; }
    catch (e) { if (/401|403|expired|TRIAL/i.test(String((e && e.message) || e))) throw e; /* not in this module: try the next */ }
  }
  return null;
}
async function getContactFull(id) {
  if (DEMO) return { id, Full_Name: ({ c1: 'Dr. Shabir Ahmad Parah', c2: 'Melanie Malone', c3: 'Subin Scaria' })[id] || 'Demo', Email: id + '@example.com', Mobile: '+910000000000', Designation: 'Professor', Country: 'India' };
  const f = 'Full_Name,Email,Mobile,Designation,Department,College_Institute_University_industry_Name,Address_for_Hardcopy,Country,Award_Name,Select_Award';
  const j = await z('GET', `/Contacts/${id}?fields=${f}`);
  return (j.data || [])[0] || null;
}

async function closeTask(id, note) {
  if (DEMO) { const t = demoTasks.find((x) => x.id === id); if (t) t.Status = 'Completed'; return { ok: true }; }
  const cur = await z('GET', `/Tasks/${id}?fields=Description`);
  const old = (cur.data?.[0]?.Description) || '';
  const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const desc = `${old}\n\n[Closed via CRM Portal ${stamp}] ${note || ''}`.trim();
  return z('PUT', '/Tasks', { data: [{ id, Status: 'Completed', Description: desc }], trigger: [] });
}

async function addNote(module, id, title, content) {
  if (DEMO) return { ok: true };
  return z('POST', '/Notes', { data: [{ Note_Title: title, Note_Content: content, Parent_Id: { module: { api_name: module }, id } }] });
}

async function findByEmail(email) {
  if (DEMO) return { module: 'Contacts', id: 'c1', name: 'Demo Contact' };
  for (const m of ['Contacts', 'Leads']) {
    try {
      const j = await z('GET', `/${m}/search?email=${encodeURIComponent(email)}&fields=Full_Name,Email`);
      if (j.data?.[0]) return { module: m, id: j.data[0].id, name: j.data[0].Full_Name };
    } catch (_) { /* 204 / no result */ }
  }
  return null;
}

// WhatsApp messages (Interakt) from the last N days, newest first.
async function waMessages(days) {
  if (DEMO) {
    const t = (m) => new Date(Date.now() - m * 60000).toISOString();
    return [
      { id: 'w1', Message_Direction: 'Incoming', Message_Text: 'Please send invitation letter', Mobile_Number: '919000000001', Interakt_Account_Name: { name: 'Edwin INC' }, Contact: { id: 'c1', name: 'Dr. Shabir Ahmad Parah' }, Message_Date_Time: t(30) },
      { id: 'w2', Message_Direction: 'Incoming', Message_Text: 'Thanks', Mobile_Number: '919000000002', Interakt_Account_Name: { name: 'Delhi-Crest' }, Contact: { id: 'c3', name: 'Subin Scaria' }, Message_Date_Time: t(20) },
      { id: 'w3', Message_Direction: 'Incoming', Message_Text: 'Need Email', Mobile_Number: '919000000003', Interakt_Account_Name: { name: 'DYA Research Center' }, Contact: null, Message_Date_Time: t(10) },
    ];
  }
  const cutoff = Date.now() - days * 86400000, out = [];
  for (let page = 1; page <= 10; page++) {
    const j = await z('GET', `/WhatsApp_Conversations?fields=Message_Direction,Message_Text,Mobile_Number,Interakt_Account_Name,Contact,Message_Date_Time,Created_Time&per_page=200&page=${page}&sort_by=Created_Time&sort_order=desc`);
    const d = j.data || []; out.push(...d.filter((x) => new Date(x.Message_Date_Time || x.Created_Time).getTime() >= cutoff));
    if (!j.info?.more_records || !d.length || new Date(d[d.length - 1].Created_Time).getTime() < cutoff) break;
  }
  return out;
}

// ALL tasks (open or closed) of one Contact/Lead - used to avoid duplicate tasks.
async function tasksOf(module, id) {
  if (DEMO) return demoTasks.filter((t) => t.Who_Id && t.Who_Id.id === id);
  try {
    const j = await z('GET', `/${module}/${id}/Tasks?fields=Subject,Status,Created_Time&per_page=100&sort_by=Created_Time&sort_order=desc`);
    return j.data || [];
  } catch (_) { return null; } // null = could not check
}

async function updateRecord(module, id, fields) {
  if (DEMO) { if (module === 'Tasks') { const t = demoTasks.find((x) => x.id === id); if (t) { Object.assign(t, fields); if (fields.Owner?.id) { const u = demoUsers.find((x) => x.id === fields.Owner.id); if (u) t.Owner = { id: u.id, name: u.full_name }; } } } return { ok: true }; }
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

async function listWorkflows() {
  if (DEMO) return demoWorkflows;
  const j = await z('GET', '/settings/automation/workflow_rules');
  return j.workflow_rules || j.data || [];
}

module.exports = { DEMO, getPersonPhones, taskContext, searchContactsByPhone, getContactFull, searchContacts, listTasks, getContact, closeTask, addNote, findByEmail, tasksOf, waMessages, updateRecord, createTask, listWorkflows, listUsers };

// GeM tenders (module GeM_Tenders)
async function gemTenders() {
  if (DEMO) return [{ id: 'g1', Bid_Number: 'GEM/2026/B/8269722', Items: 'Register (V2)', Quantity: 9, Buyer_Department: 'Department Of Military Affairs', Bid_End_Date: '2026-11-17', EMD_Amount: 0, Bid_Score: 80, Bid_Status: 'New', Eligibility: 'Eligible', Our_Rate: null }];
  const out = [];
  for (let p = 1; p <= 5; p++) {
    const j = await z('GET', `/GeM_Tenders?fields=Bid_Number,Items,Quantity,Buyer_Department,Bid_End_Date,EMD_Amount,Bid_Score,Bid_Status,Eligibility,Eligibility_Reason,Our_Rate,Bid_Document_Link,GeM_Bid_ID,Catalogue_Match&per_page=200&page=${p}&sort_by=Created_Time&sort_order=desc`);
    out.push(...(j.data || [])); if (!j.info?.more_records) break;
  }
  return out.sort((a, b) => String(a.Bid_End_Date || '9').localeCompare(String(b.Bid_End_Date || '9')));
}
module.exports.gemTenders = gemTenders;

module.exports.rawGet = (path) => z('GET', path);

// Interakt accounts (one record per brand) live in Zoho: Interakt_Account_Configurations. The API key is read here ONLY to send, kept in memory 10 min, never logged or returned to the browser.
let interaktCache = null;
async function interaktAccounts() {
  if (DEMO) return [];
  if (interaktCache && Date.now() - interaktCache.at < 600000) return interaktCache.rows;
  const j = await z('GET', '/Interakt_Account_Configurations?fields=Name,API_Key,Account_Status,Interakt_WhatsApp_Number&per_page=50');
  const rows = (j.data || []).map((r) => ({ name: r.Name || '', key: String(r.API_Key || '').trim(), status: r.Account_Status || '', number: r.Interakt_WhatsApp_Number || '' }));
  interaktCache = { at: Date.now(), rows };
  return rows;
}
module.exports.interaktAccounts = interaktAccounts;

// read-only COQL query (used by the proceedings name check)
module.exports.coql = (select_query) => z('POST', '/coql', { select_query });
