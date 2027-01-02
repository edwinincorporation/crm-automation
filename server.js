const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { db, hash, verify, log } = require('./lib/db');
const crm = require('./lib/crm');
const { send } = require('./lib/senders');
const A = require('./lib/analyze');
const E = require('./lib/engine');
const AS = require('./lib/assign');
const LT = require('./lib/letters');
const MM = require('./lib/mailmeter');
const WA = require('./lib/whatsapp');
const GEM = require('./lib/gem');
const CL = require('./lib/closure');
const AIC = require('./lib/aicall');
const PR = require('./lib/proceedings');

const app = express();
app.use(express.json({ limit: '2mb' }));

// ---------- sessions ----------
const sessions = new Map();
const cookie = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]));
function auth(roles) {
  return (req, res, next) => {
    const s = sessions.get(cookie(req).sid);
    if (!s) return res.status(401).json({ error: 'Login required' });
    if (roles && !roles.includes(s.role)) return res.status(403).json({ error: 'Not allowed for your role' });
    req.user = s; next();
  };
}
const ANY = auth();
const MGR = auth(['admin', 'manager']);
const ADM = auth(['admin']);

const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (a.n >= 8 && Date.now() - a.t < 600000) return res.status(429).json({ error: 'Too many attempts, wait 10 minutes' });
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(req.body.username || ''));
  if (!u || !verify(String(req.body.password || ''), u.pass_hash)) {
    attempts.set(ip, { n: a.n + 1, t: a.t }); return res.status(401).json({ error: 'Wrong username or password' });
  }
  attempts.delete(ip);
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { username: u.username, role: u.role });
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${process.env.COOKIE_SECURE === '1' ? '; Secure' : ''}`);
  log(u.username, 'login', '');
  res.json({ username: u.username, role: u.role, demo: crm.DEMO });
});
app.post('/api/logout', (req, res) => { sessions.delete(cookie(req).sid); res.json({ ok: true }); });
app.get('/api/me', ANY, (req, res) => res.json({ ...req.user, demo: crm.DEMO }));
app.get('/api/crm/status', ANY, async (req, res) => res.json(await crm.status(req.query.fresh === '1'))); // DCE CRM juda hai ya nahi (key kabhi nahi dikhti)

// ---------- Edwin Dialer AI receptionist: who is calling (secret header, no login) ----------
app.get('/api/ai-receptionist/customer', async (req, res) => {
  const want = String(process.env.AI_RECEPTIONIST_SECRET || ''), got = String(req.headers['x-ai-receptionist-secret'] || '');
  const ok = want.length >= 16 && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  if (!ok) return res.status(401).json({ error: 'Not allowed' });
  try { res.json(await require('./lib/receptionist').lookup(req.query.phone)); }
  catch (e) { res.json({ found: false }); } // the dialer must always be able to answer the call
});

app.post('/api/ai-receptionist/task', express.json({ limit: '20kb' }), async (req, res) => {
  const want = String(process.env.AI_RECEPTIONIST_SECRET || ''), got = String(req.headers['x-ai-receptionist-secret'] || '');
  const ok = want.length >= 16 && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  if (!ok) return res.status(401).json({ error: 'Not allowed' });
  try { const r = await require('./lib/receptionist').createTaskFromCall(req.body || {}); log('ai-receptionist', 'task_from_call', JSON.stringify({ ok: r.ok, dry: !!r.dry, dup: !!r.duplicate })); res.json(r); }
  catch (e) { res.json({ ok: false, error: 'could not save; tell the caller the team will call back' }); }
});

// ---------- users (admin) ----------
app.get('/api/users', ADM, (req, res) => res.json(db.prepare('SELECT id,username,role,created_at FROM users').all()));
app.post('/api/users', ADM, (req, res) => {
  const { username, password, role } = req.body;
  if (!username || !password || password.length < 8) return res.status(400).json({ error: 'Username and password (min 8 chars) required' });
  if (!['admin', 'manager', 'executive'].includes(role)) return res.status(400).json({ error: 'Bad role' });
  try { db.prepare('INSERT INTO users(username,pass_hash,role) VALUES(?,?,?)').run(username, hash(password), role); }
  catch { return res.status(400).json({ error: 'Username exists' }); }
  log(req.user.username, 'user_create', `${username} (${role})`);
  res.json({ ok: true });
});
app.delete('/api/users/:id', ADM, (req, res) => {
  const u = db.prepare('SELECT username FROM users WHERE id=?').get(req.params.id);
  if (!u || u.username === req.user.username) return res.status(400).json({ error: 'Cannot delete this user' });
  db.prepare('DELETE FROM users WHERE id=?').run(req.params.id);
  log(req.user.username, 'user_delete', u.username); res.json({ ok: true });
});

// ---------- action rules ----------
app.get('/api/rules', ANY, (req, res) => res.json(db.prepare('SELECT * FROM action_rules ORDER BY id').all()));
app.post('/api/rules', MGR, (req, res) => {
  const r = req.body;
  if (!r.name || !r.match_value || !['email', 'letter', 'whatsapp'].includes(r.action_type) || !r.body) return res.status(400).json({ error: 'name, match text, action type and message are required' });
  if (r.id) {
    db.prepare('UPDATE action_rules SET name=?,match_field=?,match_value=?,action_type=?,subject=?,body=?,require_approval=?,active=? WHERE id=?')
      .run(r.name, r.match_field || 'Subject', r.match_value, r.action_type, r.subject || '', r.body, r.require_approval ? 1 : 0, r.active === false ? 0 : 1, r.id);
  } else {
    db.prepare('INSERT INTO action_rules(name,match_field,match_value,action_type,subject,body,require_approval) VALUES(?,?,?,?,?,?,?)')
      .run(r.name, r.match_field || 'Subject', r.match_value, r.action_type, r.subject || '', r.body, r.require_approval === false ? 0 : 1);
  }
  log(req.user.username, 'rule_save', r.name); res.json({ ok: true });
});
app.delete('/api/rules/:id', MGR, (req, res) => { db.prepare('DELETE FROM action_rules WHERE id=?').run(req.params.id); log(req.user.username, 'rule_delete', req.params.id); res.json({ ok: true }); });

// ---------- Task Closer ----------
app.get('/api/tasks', ANY, async (req, res) => {
  try {
    const tasks = await crm.listTasks({ status: req.query.status, dept: req.query.dept, q: req.query.q });
    const rules = db.prepare('SELECT * FROM action_rules WHERE active=1').all();
    // all open tasks are thousands now: send the newest 500 (without the long Description) and the real total
    res.json({ total: tasks.length, rows: tasks.slice(0, 500).map(({ Description, ...t }) => ({ ...t, rules: matchRules(t, rules).map((r) => ({ id: r.id, name: r.name, action_type: r.action_type })) })) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

function matchRules(task, rules) {
  return rules.filter((r) => {
    const hay = r.match_field === 'Dept_Name' ? task.Dept_Name || '' : task.Subject || '';
    return hay.toLowerCase().includes(r.match_value.toLowerCase());
  });
}
const fill = (tpl, v) => String(tpl || '').replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? '');
function contactFromDescription(d) {
  return { email: (String(d || '').match(/Email:\s*([^\s]+@[^\s]+)/i) || [])[1], phone: (String(d || '').match(/Phone:\s*([+\d][\d\s-]{8,})/i) || [])[1] };
}

// Close selected tasks. Builds actions from rules; those needing approval go to the Outbox.
app.post('/api/tasks/close', MGR, async (req, res) => {
  const { ids = [], note = '', skipActions = false } = req.body;
  if (!ids.length) return res.status(400).json({ error: 'No tasks selected' });
  const rules = db.prepare('SELECT * FROM action_rules WHERE active=1').all();
  const all = await crm.listTasks({}).catch((e) => { res.status(502).json({ error: e.message }); return null; });
  if (!all) return;
  const results = [];
  for (const id of ids) {
    const t = all.find((x) => String(x.id) === String(id));
    if (!t) { results.push({ id, error: 'Task not found or already closed' }); continue; }
    const out = { id, subject: t.Subject, queued: 0, sent: 0, errors: [] };
    try {
      if (!skipActions) {
        const c = contactFromDescription(t.Description);
        let contact = null;
        try { contact = await crm.getContact(t.Who_Id?.id); } catch (_) {}
        const vars = {
          name: t.Who_Id?.name || contact?.Full_Name || '', subject: t.Subject || '', dept: t.Dept_Name || '',
          email: contact?.Email || c.email || '', phone: contact?.Mobile || contact?.Phone || c.phone || '', note,
        };
        for (const r of matchRules(t, rules)) {
          const info = db.prepare('INSERT INTO outbox(task_id,task_subject,rule_id,action_type,to_name,to_email,to_phone,subject,body,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
            .run(String(t.id), t.Subject, r.id, r.action_type, vars.name, vars.email, vars.phone, fill(r.subject, vars), fill(r.body, vars), 'pending', req.user.username);
          if (r.require_approval) { out.queued++; continue; }
          const ok = await dispatch(info.lastInsertRowid, req.user.username);
          ok ? out.sent++ : out.errors.push('send failed (see Outbox)');
        }
      }
      await crm.closeTask(t.id, note);
      db.prepare('INSERT INTO manual_actions(user,task_subject,dept,kind) VALUES(?,?,?,?)').run(req.user.username, t.Subject, t.Dept_Name || '', 'close');
      log(req.user.username, 'task_close', `${t.id} ${t.Subject}`);
    } catch (e) { out.errors.push(e.message); }
    results.push(out);
  }
  res.json({ results });
});

async function dispatch(outboxId, user) {
  const item = db.prepare('SELECT * FROM outbox WHERE id=?').get(outboxId);
  try {
    const r = await send(item);
    db.prepare("UPDATE outbox SET status=?, sent_at=CURRENT_TIMESTAMP, error=NULL WHERE id=?").run(r.dry ? 'sent (dry run)' : 'sent', outboxId);
    log(user, 'send_' + item.action_type, `${item.to_name} ${item.to_email || item.to_phone}`);
    return true;
  } catch (e) {
    db.prepare("UPDATE outbox SET status='failed', error=? WHERE id=?").run(e.message, outboxId);
    return false;
  }
}

// ---------- Outbox ----------
app.get('/api/outbox', ANY, (req, res) => res.json(db.prepare('SELECT * FROM outbox ORDER BY id DESC LIMIT 300').all()));
app.post('/api/outbox/:id/approve', MGR, async (req, res) => {
  const it = db.prepare('SELECT * FROM outbox WHERE id=?').get(req.params.id);
  if (!it || !['pending', 'failed'].includes(it.status)) return res.status(400).json({ error: 'Not pending' });
  if (req.body.body !== undefined) db.prepare('UPDATE outbox SET body=?, subject=? WHERE id=?').run(String(req.body.body), String(req.body.subject ?? it.subject), it.id);
  const ok = await dispatch(it.id, req.user.username);
  res.json({ ok, item: db.prepare('SELECT * FROM outbox WHERE id=?').get(it.id) });
});
app.post('/api/outbox/:id/reject', MGR, (req, res) => {
  db.prepare("UPDATE outbox SET status='rejected' WHERE id=? AND status IN ('pending','failed')").run(req.params.id);
  log(req.user.username, 'outbox_reject', req.params.id); res.json({ ok: true });
});

// ---------- Workflow Analysis ----------
app.get('/api/workflows', MGR, async (req, res) => {
  try { res.json(A.analyzeWorkflows(await crm.listWorkflows())); } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---------- Email Analysis ----------
// Ingest an email (paste in UI, or POST from Gmail Apps Script / n8n using the INGEST_KEY header).
function ingest(m) {
  const body = String(m.body || '').slice(0, 20000), subject = String(m.subject || '');
  const cat = A.classify(subject, body), ex = A.extract(subject, body);
  const props = A.propose(cat, m.from_email, subject, ex);
  const info = db.prepare('INSERT INTO email_queue(from_email,from_name,subject,body,category,extracted,proposals) VALUES(?,?,?,?,?,?,?)')
    .run(m.from_email || '', m.from_name || '', subject, body, cat, JSON.stringify(ex), JSON.stringify(props));
  return info.lastInsertRowid;
}
app.post('/api/emails/ingest', (req, res, next) => {
  if (process.env.INGEST_KEY && req.headers['x-ingest-key'] === process.env.INGEST_KEY) { req.user = { username: 'ingest' }; return next(); }
  ANY(req, res, next);
}, (req, res) => {
  if (!req.body.from_email || !req.body.body) return res.status(400).json({ error: 'from_email and body required' });
  const id = ingest(req.body); log(req.user.username, 'email_ingest', req.body.subject || ''); res.json({ id });
});
app.get('/api/emails', ANY, (req, res) => res.json(db.prepare('SELECT * FROM email_queue ORDER BY id DESC LIMIT 200').all().map((r) => ({ ...r, extracted: JSON.parse(r.extracted), proposals: JSON.parse(r.proposals) }))));
app.post('/api/emails/:id/apply', MGR, async (req, res) => {
  const row = db.prepare('SELECT * FROM email_queue WHERE id=?').get(req.params.id);
  if (!row || row.status !== 'pending') return res.status(400).json({ error: 'Not pending' });
  const props = JSON.parse(row.proposals);
  const chosen = (req.body.indexes || props.map((_, i) => i)).map((i) => props[i]).filter(Boolean);
  try {
    const rec = await crm.findByEmail(row.from_email);
    if (!rec) return res.status(404).json({ error: 'No Contact/Lead found for ' + row.from_email });
    const done = [];
    for (const p of chosen) {
      if (p.type === 'note') await crm.addNote(rec.module, rec.id, p.title, `${p.content}\n\n${row.body.slice(0, 1500)}`);
      if (p.type === 'field') await crm.updateRecord(rec.module, rec.id, { [p.field]: p.value });
      if (p.type === 'task') await crm.createTask(rec.module === 'Contacts' ? rec.id : null, p.subject, new Date(Date.now() + 86400000).toISOString().slice(0, 10), `From email: ${row.subject}\n${row.from_email}`);
      done.push(p.label || p.type);
    }
    db.prepare("UPDATE email_queue SET status='applied' WHERE id=?").run(row.id);
    log(req.user.username, 'email_apply', `${row.from_email}: ${done.join(', ')}`);
    res.json({ ok: true, record: rec, done });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
app.post('/api/emails/:id/dismiss', MGR, (req, res) => { db.prepare("UPDATE email_queue SET status='dismissed' WHERE id=?").run(req.params.id); res.json({ ok: true }); });


// ---------- Macros ----------
const STEP_TYPES = ['update_fields', 'assign', 'note', 'create_task', 'message', 'close'];
function cleanSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('Add at least one step');
  return steps.map((s) => {
    if (!STEP_TYPES.includes(s.type)) throw new Error('Unknown step ' + s.type);
    if (s.type === 'update_fields') {
      const f = {};
      for (const [k, v] of Object.entries(s.fields || {})) { if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error('Bad field name: ' + k); f[k] = v; }
      if (!Object.keys(f).length) throw new Error('Field update has no fields');
      return { type: s.type, fields: f };
    }
    if (s.type === 'assign') { if (!s.owner) throw new Error('Assign needs a person'); return { type: s.type, owner: String(s.owner) }; }
    if (s.type === 'note') return { type: s.type, text: String(s.text || '') };
    if (s.type === 'create_task') { if (!s.subject) throw new Error('Follow-up task needs a subject'); return { type: s.type, subject: String(s.subject), days: Math.max(0, +s.days || 1) }; }
    if (s.type === 'message') {
      if (!['email', 'letter', 'whatsapp'].includes(s.channel) || !s.body) throw new Error('Message needs channel and text');
      return { type: s.type, channel: s.channel, subject: String(s.subject || ''), body: String(s.body), approval: s.approval !== false };
    }
    return { type: 'close', note: String(s.note || '') };
  });
}
app.get('/api/macros', ANY, (req, res) => res.json(db.prepare('SELECT * FROM macros ORDER BY name').all().map((m) => ({ ...m, steps: JSON.parse(m.steps), summary: E.describe(JSON.parse(m.steps)) }))));
app.post('/api/macros', MGR, (req, res) => {
  try {
    const { id, name } = req.body; if (!name) throw new Error('Macro name required');
    const steps = JSON.stringify(cleanSteps(req.body.steps));
    if (id) db.prepare('UPDATE macros SET name=?, steps=? WHERE id=?').run(name, steps, id);
    else db.prepare('INSERT INTO macros(name,steps) VALUES(?,?)').run(name, steps);
    log(req.user.username, 'macro_save', name); res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: /UNIQUE/.test(e.message) ? 'A macro with this name exists' : e.message }); }
});
app.delete('/api/macros/:id', MGR, (req, res) => {
  if (db.prepare('SELECT 1 FROM automations WHERE macro_id=?').get(req.params.id)) return res.status(400).json({ error: 'An automation uses this macro. Remove it first.' });
  db.prepare('DELETE FROM macros WHERE id=?').run(req.params.id); log(req.user.username, 'macro_delete', req.params.id); res.json({ ok: true });
});
const crmUsers = async (req, res) => { try { res.json(await crm.listUsers()); } catch (e) { res.status(502).json({ error: e.message }); } };
app.get('/api/crm-users', ANY, crmUsers);
app.get('/api/zoho-users', ANY, crmUsers); // old address, kept so an open browser tab keeps working

// Run a macro by hand on selected tasks (also recorded so the portal can later suggest rules).
app.post('/api/tasks/run-macro', MGR, async (req, res) => {
  const macro = db.prepare('SELECT * FROM macros WHERE id=?').get(req.body.macro_id);
  const ids = req.body.ids || [];
  if (!macro || !ids.length) return res.status(400).json({ error: 'Choose a macro and tasks' });
  try {
    const all = await crm.listTasks({}); const results = [];
    for (const id of ids) {
      const t = all.find((x) => String(x.id) === String(id));
      if (!t) { results.push({ id, error: 'Task not found or already closed' }); continue; }
      const steps = await E.applyMacro(t, macro, req.user.username, { dry: !!req.body.dry });
      if (!req.body.dry) db.prepare('INSERT INTO manual_actions(user,task_subject,dept,kind,macro_id) VALUES(?,?,?,?,?)').run(req.user.username, t.Subject, t.Dept_Name || '', 'macro', macro.id);
      results.push({ id, subject: t.Subject, steps });
    }
    res.json({ results });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---------- Automations + Scheduler ----------
app.get('/api/automations', ANY, (req, res) => res.json(db.prepare('SELECT a.*, m.name macro_name FROM automations a LEFT JOIN macros m ON m.id=a.macro_id ORDER BY a.id').all()));
app.post('/api/starter/missed-call', MGR, (req, res) => {
  let m = db.prepare("SELECT id FROM macros WHERE name='Missed call - done'").get();
  if (!m) { db.prepare('INSERT INTO macros(name,steps) VALUES(?,?)').run('Missed call - done', JSON.stringify(cleanSteps([{ type: 'note', text: 'Missed call checked' }, { type: 'close' }]))); m = db.prepare("SELECT id FROM macros WHERE name='Missed call - done'").get(); }
  if (!db.prepare("SELECT 1 FROM automations WHERE name='Missed call tasks'").get())
    db.prepare('INSERT INTO automations(name,match_field,match_value,status_filter,min_overdue_days,macro_id,schedule,mode,max_per_run,last_run) VALUES(?,?,?,?,?,?,?,?,?,?)').run('Missed call tasks', 'Subject', 'missed call', '', 0, m.id, JSON.stringify({ type: 'manual' }), 'preview', 50, new Date().toISOString());
  log(req.user.username, 'starter', 'missed-call macro + preview automation'); res.json({ ok: true });
});
app.post('/api/automations', MGR, (req, res) => {
  const a = req.body;
  if (!a.name || !db.prepare('SELECT 1 FROM macros WHERE id=?').get(a.macro_id)) return res.status(400).json({ error: 'Name and a valid macro are required' });
  if (!a.match_value && !a.status_filter && !(+a.min_overdue_days > 0)) return res.status(400).json({ error: 'Add at least one condition (match text, status or overdue days) so it does not touch every task' });
  const sch = a.schedule || { type: 'manual' };
  if (sch.type === 'times' && !(sch.times || []).every((t) => /^\d\d:\d\d$/.test(t))) return res.status(400).json({ error: 'Times must look like 09:30' });
  const mode = ['preview', 'approve', 'auto'].includes(a.mode) ? a.mode : 'preview';
  const args = [a.name, a.match_field === 'Dept_Name' ? 'Dept_Name' : 'Subject', a.match_value || '', a.status_filter || '', +a.min_overdue_days || 0, a.macro_id, JSON.stringify(sch), mode, Math.min(200, +a.max_per_run || 25)];
  if (a.id) db.prepare('UPDATE automations SET name=?,match_field=?,match_value=?,status_filter=?,min_overdue_days=?,macro_id=?,schedule=?,mode=?,max_per_run=? WHERE id=?').run(...args, a.id);
  else db.prepare('INSERT INTO automations(name,match_field,match_value,status_filter,min_overdue_days,macro_id,schedule,mode,max_per_run,last_run) VALUES(?,?,?,?,?,?,?,?,?,?)').run(...args, new Date().toISOString()); // first scheduled run waits for the next slot
  log(req.user.username, 'automation_save', `${a.name} [${mode}]`); res.json({ ok: true });
});
app.post('/api/automations/:id/toggle', MGR, (req, res) => { db.prepare('UPDATE automations SET active=1-active WHERE id=?').run(req.params.id); res.json({ ok: true }); });
app.delete('/api/automations/:id', MGR, (req, res) => { db.prepare('DELETE FROM automations WHERE id=?').run(req.params.id); db.prepare('DELETE FROM auto_seen WHERE automation_id=?').run(req.params.id); res.json({ ok: true }); });
app.post('/api/automations/:id/run', MGR, async (req, res) => {
  const a = db.prepare('SELECT * FROM automations WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  try { res.json(await E.runAutomation(a, req.user.username)); } catch (e) { res.status(502).json({ error: e.message }); }
});
app.post('/api/automations/:id/reset', MGR, (req, res) => { db.prepare('DELETE FROM auto_seen WHERE automation_id=?').run(req.params.id); res.json({ ok: true }); });

app.get('/api/pending', ANY, (req, res) => res.json(db.prepare("SELECT p.*, m.name macro_name, a.name automation_name FROM pending_actions p LEFT JOIN macros m ON m.id=p.macro_id LEFT JOIN automations a ON a.id=p.automation_id WHERE p.status='pending' ORDER BY p.id DESC LIMIT 300").all()));
app.post('/api/pending/:id/approve', MGR, async (req, res) => {
  const p = db.prepare("SELECT * FROM pending_actions WHERE id=? AND status='pending'").get(req.params.id);
  if (!p) return res.status(400).json({ error: 'Not pending' });
  try {
    const macro = db.prepare('SELECT * FROM macros WHERE id=?').get(p.macro_id);
    const t = (await crm.listTasks({})).find((x) => String(x.id) === p.task_id);
    if (!t) { db.prepare("UPDATE pending_actions SET status='gone' WHERE id=?").run(p.id); return res.status(400).json({ error: 'Task no longer open' }); }
    const out = await E.applyMacro(t, macro, req.user.username);
    db.prepare("UPDATE pending_actions SET status='done', result=? WHERE id=?").run(out.join('; '), p.id);
    res.json({ ok: true, out });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
app.post('/api/pending/:id/reject', MGR, (req, res) => { db.prepare("UPDATE pending_actions SET status='rejected' WHERE id=? AND status='pending'").run(req.params.id); res.json({ ok: true }); });

// ---------- Mail Meter Check ----------
app.get('/api/mailmeter/check', ANY, async (req, res) => { try { res.json(await MM.check(req.query.days)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/mailmeter/create', MGR, async (req, res) => { try { res.json(await MM.create((req.body.keys || []).slice(0, 100), req.user.username)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/mailmeter/create-calls', MGR, async (req, res) => { try { res.json(await MM.createCalls((req.body.keys || []).slice(0, 100), req.user.username)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/mailmeter/ext-replies', express.json({ limit: '1mb' }), (req, res) => { // called by the Apps Script in each care@ mailbox; no login, secret key instead
  if (!require('./lib/mailext').keyOk(req.headers['x-ingest-key'])) return res.status(401).json({ error: 'Not allowed' });
  try { res.json(require('./lib/mailext').ingest(req.body)); } catch (e) { res.status(500).json({ error: 'could not save' }); }
});
app.get('/api/mailmeter/ext-script', MGR, (req, res) => res.type('text/plain').send(require('./lib/mailext').script('https://' + (req.headers['x-forwarded-host'] || req.headers.host))));
// ---------- Gmail connect for the care@ mailboxes (read-only) ----------
const GM = require('./lib/gmail');
app.get('/api/gmail/status', MGR, (req, res) => res.json(GM.status()));
app.post('/api/gmail/disconnect', MGR, async (req, res) => { try { await GM.disconnect(req.body.mailbox, req.user.username); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: String(e.message || e) }); } });
app.post('/api/gmail/poll', MGR, async (req, res) => { try { res.json(await GM.poll(true)); } catch (e) { res.status(500).json({ error: String(e.message || e) }); } });
app.post('/api/mailmeter/skip', MGR, (req, res) => res.json(MM.skip((req.body.keys || []).slice(0, 300), req.user.username)));
app.get('/api/mailmeter/auto', ANY, (req, res) => res.json(MM.autoGet()));
app.post('/api/mailmeter/auto', MGR, (req, res) => { try { res.json(MM.autoSet(String(req.body.mode), req.body.hour)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/mailmeter/auto-now', MGR, async (req, res) => { try { res.json(await MM.autoRun(true) || {}); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/whatsapp/check', ANY, async (req, res) => { try { res.json(await WA.check(req.query.days)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/whatsapp/create', MGR, async (req, res) => { try { res.json(await WA.create((req.body.keys || []).slice(0, 100), req.user.username)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/whatsapp/skip', MGR, (req, res) => res.json(WA.skip((req.body.keys || []).slice(0, 300), req.user.username)));
app.get('/api/whatsapp/brands', ANY, (req, res) => res.json(WA.brands()));
app.post('/api/whatsapp/brands', MGR, (req, res) => res.json(WA.setBrands(req.body.map)));
app.get('/api/whatsapp/auto', ANY, (req, res) => res.json(WA.autoGet()));
app.post('/api/whatsapp/auto', MGR, (req, res) => { try { res.json(WA.autoSet(String(req.body.mode), req.body.hour)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/gem/list', ANY, async (req, res) => { try { res.json(await GEM.list()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/gem/options', ANY, (req, res) => res.json(GEM.build(req.body.qty, req.body.rates, req.body.cost)));
app.post('/api/gem/cfg', MGR, (req, res) => res.json(GEM.setCfg(req.body)));
app.post('/api/gem/choose', MGR, async (req, res) => { try { res.json(await GEM.choose(String(req.body.id), req.body.rate, req.body.qty, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/mode', ANY, (req, res) => res.json({ dry: require('./lib/mode').isDry() }));
app.post('/api/mode', ADM, (req, res) => { const on = !!req.body.dry; require('./lib/mode').setDry(on); log(req.user.username, 'mode_change', on ? 'TEST MODE on' : 'LIVE MODE on'); res.json({ dry: on }); });
app.get('/api/mailmeter/schema', MGR, async (req, res) => { try { res.json(await MM.schemaPeek()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/mailmeter/call', ANY, (req, res) => res.json(MM.callGet()));
app.post('/api/mailmeter/call', MGR, (req, res) => res.json(MM.callSet(!!req.body.on, req.body.words)));
app.post('/api/mailmeter/prefix', MGR, (req, res) => { MM.setPrefix(req.body.prefix); res.json({ ok: true }); });

// ---------- Send Letter ----------
app.get('/api/letters/contacts', ANY, async (req, res) => { try { res.json(await LT.search(req.query.q)); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/letters/queue', ANY, async (req, res) => { try { res.json(await LT.queue()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/letters/templates', ANY, async (req, res) => { try { res.json((await LT.templates()).map((t) => ({ key: t.key, name: t.name }))); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/letters/senders', ANY, async (req, res) => { try { res.json(await LT.senders()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/letters/senders', auth(['admin']), (req, res) => { try { const l = LT.saveSenders(req.body.text); log(req.user.username, 'letter_senders', `${l.length} sender(s)`); res.json({ ok: true, n: l.length }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/letters/preview', MGR, async (req, res) => { try { res.json(await LT.preview((req.body.items || req.body.ids || []).slice(0, 50), String(req.body.sender || ''))); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/letters/send', MGR, async (req, res) => {
  const ids = (req.body.items || req.body.ids || []).slice(0, 50); if (!ids.length) return res.status(400).json({ error: 'Kam se kam ek contact chuno' });
  try { res.json(await LT.send(ids, req.user.username, String(req.body.sender || ''))); } catch (e) { res.status(502).json({ error: e.message }); }
});
app.get('/api/letters/map', ANY, (req, res) => res.json(LT.getMap()));
app.post('/api/letters/map', MGR, (req, res) => { const m = LT.saveMap(req.body.map); log(req.user.username, 'letter_map', `${m.length} mapping(s)`); res.json(m); });
app.get('/api/letters/config', MGR, (req, res) => res.json(LT.config()));
app.post('/api/letters/config', auth(['admin']), (req, res) => { LT.saveConfig(req.body || {}); log(req.user.username, 'letter_config', 'updated'); res.json(LT.config()); });
app.get('/api/letters/log', ANY, (req, res) => res.json(db.prepare('SELECT * FROM letter_log ORDER BY id DESC LIMIT 100').all()));

// ---------- Employees, assignment rules, learning ----------
app.get('/api/employees', ANY, async (req, res) => { try { await AS.autoStaff(); } catch (_) { /* keep list as is */ } res.json(db.prepare('SELECT * FROM employees ORDER BY active DESC, name').all()); });
app.post('/api/employees', MGR, (req, res) => {
  if (!req.body.name) return res.status(400).json({ error: 'Name required' });
  try { db.prepare('INSERT INTO employees(name,zoho_user_id) VALUES(?,?)').run(req.body.name.trim(), req.body.zoho_user_id || null); } catch { return res.status(400).json({ error: 'Already in roster' }); }
  res.json({ ok: true });
});
app.get('/api/employees/from-tasks', MGR, async (req, res) => { try { res.json(await AS.namesFromTasks()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/employees/import', MGR, (req, res) => { const n = AS.importNames(req.body.names || []); log(req.user.username, 'employees_import', `${n} added`); res.json({ added: n }); });
app.put('/api/employees/:id/aliases', MGR, (req, res) => { db.prepare('UPDATE employees SET aliases=? WHERE id=?').run(String(req.body.aliases || '').slice(0, 300), req.params.id); res.json({ ok: true }); });
app.post('/api/employees/sync', MGR, async (req, res) => { try { res.json(await AS.syncEmployees()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/employees/:id/toggle', MGR, (req, res) => {
  db.prepare('UPDATE employees SET active=1-active WHERE id=?').run(req.params.id);
  const e = db.prepare('SELECT name,active FROM employees WHERE id=?').get(req.params.id);
  log(req.user.username, 'employee_toggle', `${e?.name} → ${e?.active ? 'Active' : 'Inactive'}`); res.json({ ok: true });
});
app.delete('/api/employees/:id', MGR, (req, res) => { db.prepare('DELETE FROM employees WHERE id=?').run(req.params.id); res.json({ ok: true }); });

app.get('/api/assign/settings', ANY, (req, res) => res.json({ default_owner: AS.getSetting('default_owner'), assign_auto: ['1', 'preview'].includes(AS.getSetting('assign_auto')) ? AS.getSetting('assign_auto') : '0', assign_minutes: +AS.getSetting('assign_minutes', '30') }));
app.post('/api/assign/settings', MGR, (req, res) => {
  const b = req.body;
  AS.setSetting('default_owner', String(b.default_owner || '').trim()); AS.setSetting('assign_auto', ['1', 'preview'].includes(String(b.assign_auto)) ? String(b.assign_auto) : '0'); AS.setSetting('assign_minutes', Math.max(5, +b.assign_minutes || 30));
  log(req.user.username, 'assign_settings', JSON.stringify(b)); res.json({ ok: true });
});
app.get('/api/assign/name-fixes', MGR, async (req, res) => { try { res.json(await AS.nameFixes()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/assign/name-fixes', MGR, async (req, res) => { try { res.json({ results: await AS.applyNameFixes((req.body.items || []).slice(0, 200), req.user.username) }); } catch (e) { res.status(502).json({ error: e.message }); } });
app.get('/api/assign/rules', ANY, (req, res) => res.json(db.prepare('SELECT * FROM assign_rules ORDER BY id').all().map((r) => ({ ...r, employee_ids: JSON.parse(r.employee_ids || '[]') }))));
app.post('/api/assign/rules', MGR, (req, res) => {
  const r = req.body;
  if (!r.name || !r.match_value || !Array.isArray(r.employee_ids) || !r.employee_ids.length) return res.status(400).json({ error: 'Name, match text and at least one employee are required' });
  db.prepare('INSERT INTO assign_rules(name,match_field,match_value,employee_ids) VALUES(?,?,?,?)').run(r.name, r.match_field === 'Dept_Name' ? 'Dept_Name' : 'Subject', r.match_value, JSON.stringify(r.employee_ids.map(Number)));
  log(req.user.username, 'assign_rule_save', r.name); res.json({ ok: true });
});
app.put('/api/assign/rules/:id', MGR, (req, res) => {
  const r = req.body, id = +req.params.id;
  if (!db.prepare('SELECT id FROM assign_rules WHERE id=?').get(id)) return res.status(404).json({ error: 'Rule nahi mila' });
  if (!r.name || !r.match_value || !Array.isArray(r.employee_ids) || !r.employee_ids.length) return res.status(400).json({ error: 'Name, match text and at least one employee are required' });
  db.prepare('UPDATE assign_rules SET name=?, match_field=?, match_value=?, employee_ids=?, active=? WHERE id=?').run(String(r.name).trim(), r.match_field === 'Dept_Name' ? 'Dept_Name' : 'Subject', String(r.match_value).trim(), JSON.stringify([...new Set(r.employee_ids.map(Number))]), r.active === 0 || r.active === false ? 0 : 1, id);
  log(req.user.username, 'assign_rule_edit', `${id} ${r.name}`); res.json({ ok: true });
});
app.post('/api/assign/rules/:id/move', MGR, (req, res) => { // order = priority (first match wins): swap the contents of two neighbouring rules
  const id = +req.params.id, up = req.body.dir === 'up';
  const all = db.prepare('SELECT * FROM assign_rules ORDER BY id').all(), i = all.findIndex((x) => x.id === id), j = up ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= all.length) return res.json({ ok: true, moved: false });
  const a = all[i], b = all[j], upd = db.prepare('UPDATE assign_rules SET name=?, match_field=?, match_value=?, employee_ids=?, active=? WHERE id=?');
  db.transaction(() => { upd.run(b.name, b.match_field, b.match_value, b.employee_ids, b.active, a.id); upd.run(a.name, a.match_field, a.match_value, a.employee_ids, a.active, b.id); })();
  log(req.user.username, 'assign_rule_move', `${a.name} ${up ? 'up' : 'down'}`); res.json({ ok: true, moved: true });
});
app.post('/api/assign/replace-person', MGR, (req, res) => { // swap or remove one person across ALL rules; a rule that would be left empty is not touched
  const from = +req.body.from, to = req.body.to ? +req.body.to : 0;
  if (!from) return res.status(400).json({ error: 'Kisko hatana hai?' });
  const changed = [], blocked = [], upd = db.prepare('UPDATE assign_rules SET employee_ids=? WHERE id=?');
  db.transaction(() => {
    for (const r of db.prepare('SELECT * FROM assign_rules ORDER BY id').all()) {
      const ids = JSON.parse(r.employee_ids || '[]').map(Number);
      if (!ids.includes(from)) continue;
      const next = [...new Set(ids.map((x) => (x === from ? to : x)).filter(Boolean))];
      if (!next.length) { blocked.push(r.name); continue; }
      upd.run(JSON.stringify(next), r.id); changed.push(r.name);
    }
  })();
  log(req.user.username, 'assign_replace_person', `${from} -> ${to || 'removed'}: ${changed.length} changed, ${blocked.length} blocked`);
  res.json({ ok: true, changed, blocked });
});
app.delete('/api/assign/rules/:id', MGR, (req, res) => { db.prepare('DELETE FROM assign_rules WHERE id=?').run(req.params.id); res.json({ ok: true }); });
app.get('/api/assign/plan', MGR, async (req, res) => { try { res.json(await AS.plan()); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/assign/apply', MGR, async (req, res) => {
  const out = [];
  for (const it of req.body.items || []) {
    try {
      const e = await AS.applyOne(it.task_id, it.employee_id, req.user.username, { manual: !!it.manual, subject: it.subject, dept: it.dept });
      if (it.make_rule_text) db.prepare('INSERT INTO assign_rules(name,match_field,match_value,employee_ids) VALUES(?,?,?,?)').run(`${it.make_rule_text} → ${e.name}`, it.make_rule_field === 'Dept_Name' ? 'Dept_Name' : 'Subject', it.make_rule_text, JSON.stringify([e.id]));
      out.push({ task_id: it.task_id, ok: true, employee: e.name });
    } catch (e) { out.push({ task_id: it.task_id, ok: false, error: e.message }); }
  }
  res.json({ results: out });
});
app.get('/api/suggestions', ANY, (req, res) => res.json(AS.suggestions()));
app.post('/api/suggestions/accept', MGR, (req, res) => { try { res.json(AS.acceptSuggestion(req.body.key, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/suggestions/dismiss', MGR, (req, res) => { db.prepare('INSERT OR IGNORE INTO dismissed_suggestions(key) VALUES(?)').run(req.body.key); res.json({ ok: true }); });

// ---------- Dashboard + log ----------
app.get('/api/dashboard', ANY, async (req, res) => {
  try {
    const tasks = await crm.listTasks({ stale: true });
    const byDept = {}; tasks.forEach((t) => { const d = t.Dept_Name || 'Unsorted'; byDept[d] = (byDept[d] || 0) + 1; });
    const today = new Date().toISOString().slice(0, 10);
    res.json({
      open: tasks.length, overdue: tasks.filter((t) => t.Due_Date && t.Due_Date < today).length, byDept,
      letters: new Set(tasks.filter(LT.isLetterTask).map((t) => t.Who_Id?.id).filter(Boolean)).size,
      unassigned: tasks.filter((t) => !String(t.Assign_to || '').trim()).length,
      dry: require('./lib/mode').isDry(),
      pendingOutbox: db.prepare("SELECT COUNT(*) n FROM outbox WHERE status='pending'").get().n,
      pendingActions: db.prepare("SELECT COUNT(*) n FROM pending_actions WHERE status='pending'").get().n,
      pendingEmails: db.prepare("SELECT COUNT(*) n FROM email_queue WHERE status='pending'").get().n,
      closureDrafts: db.prepare("SELECT COUNT(*) n FROM closure_drafts WHERE status='draft'").get().n,
      closureWa: db.prepare("SELECT COUNT(*) n FROM closure_drafts WHERE status='draft' AND channel='whatsapp'").get().n,
      closureNeeds: db.prepare("SELECT COUNT(*) n FROM closure_drafts WHERE status='needs_reply'").get().n,
    });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
app.get('/api/summary', ANY, (req, res) => {
  const cnt = (like) => db.prepare("SELECT COUNT(*) n FROM activity WHERE at >= datetime('now','-1 day') AND action LIKE ?").get(like).n;
  let chk = null; try { chk = JSON.parse(AS.getSetting('assign_check', 'null')); } catch (_) { /* none */ }
  const errs = db.prepare("SELECT at, action, detail FROM activity WHERE at >= datetime('now','-1 day') AND (action LIKE '%error%' OR detail LIKE 'ERROR%' OR detail LIKE '%ERROR %') ORDER BY id DESC LIMIT 8").all();
  const auto = db.prepare('SELECT name, last_run, last_result FROM automations WHERE last_run IS NOT NULL ORDER BY last_run DESC LIMIT 6').all().map((a) => { let r = {}; try { r = JSON.parse(a.last_result || '{}'); } catch (_) { /* ignore */ } return { name: a.name, last_run: a.last_run, matched: r.matched, handled: r.handled, error: r.error || '' }; });
  res.json({ letters: cnt('send_letter'), assigned: cnt('assign%') - cnt('assign_check') - cnt('assign_settings') - cnt('assign_error'), assign_mode: AS.getSetting('assign_auto') || '0', assign_check: chk, errors: errs, automations: auto });
});
app.get('/api/activity', MGR, (req, res) => res.json(db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT 300').all()));

app.use(express.static(path.join(__dirname, 'public')));
const port = process.env.PORT || 3000;
// ---------- Task Closure (mail drafts) ----------
// ---------- AI Caller for calling tasks (Edwin Dialer) ----------
app.get('/api/aicall/list', ANY, (req, res) => res.json(AIC.list()));
app.post('/api/aicall/scan', MGR, async (req, res) => { try { const a = await AIC.scan(); const p = await AIC.poll(); res.json({ ...a, finished: p }); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/aicall/poll', MGR, async (req, res) => { try { res.json({ finished: await AIC.poll() }); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/aicall/approve', MGR, async (req, res) => { try { res.json(await AIC.approve(+req.body.id, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/aicall/phone', MGR, (req, res) => { try { res.json(AIC.setPhone(+req.body.id, req.body.phone, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/aicall/skip', MGR, (req, res) => { AIC.skip(+req.body.id, req.user.username); res.json({ ok: true }); });
app.post('/api/aicall/cfg', MGR, (req, res) => res.json(AIC.setCfg(req.body || {})));

app.get('/api/closure/list', ANY, (req, res) => res.json(CL.list()));
app.post('/api/closure/scan', ANY, async (req, res) => { try { const a = await CL.scan(); const f = await CL.tick(); res.json({ ...a, followups: f }); } catch (e) { res.status(502).json({ error: e.message }); } });
app.post('/api/closure/edit', MGR, (req, res) => { try { CL.edit(+req.body.id, req.body.subject, req.body.body); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/approve', MGR, async (req, res) => { try { res.json(await CL.approve(+req.body.id, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/force', MGR, (req, res) => { try { res.json(CL.force(+req.body.id, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/regen', MGR, (req, res) => { try { res.json({ ok: true, changed: CL.regen(+req.body.id, req.user.username, false) }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/forget', MGR, (req, res) => { CL.forgetLearned(String(req.body.k || '')); res.json({ ok: true }); });
app.post('/api/closure/skip', ANY, (req, res) => { CL.skip(+req.body.id, req.user.username); res.json({ ok: true }); });
app.post('/api/closure/brands', MGR, (req, res) => { try { res.json(CL.setBrands(req.body.brands)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/trust', MGR, (req, res) => { CL.setTrust(String(req.body.k), !!req.body.enabled); res.json({ ok: true }); });
app.get('/api/closure/services', ANY, (req, res) => res.json({ brands: Object.fromEntries(Object.entries(CL.brands()).map(([k, b]) => [k, b.name])), view: CL.servicesView() }));
app.post('/api/closure/services', MGR, (req, res) => { try { res.json({ ok: true, n: CL.setServices(String(req.body.brand), req.body.items) }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/preview', ANY, (req, res) => res.json({ html: CL.preview(String(req.body.body || ''), String(req.body.brand || '')) }));
app.post('/api/closure/testsend', MGR, async (req, res) => { try { res.json(await CL.testSend(+req.body.id, req.body.to, req.user.username)); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/closure/cfg', MGR, (req, res) => res.json(CL.setCfg(req.body)));

// ---------- Check Proceedings (Claude proof-reads a proceedings PDF / DOCX and says if it is print ready) ----------
app.post('/api/proceedings/check', ANY, express.raw({ type: () => true, limit: '80mb' }), (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return res.status(400).json({ error: 'Claude API key set nahi hai. Server par "bash setclaudekey.sh" chalao (ANTHROPIC_API_KEY).' });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 100) return res.status(400).json({ error: 'File nahi mili. PDF ya Word (.docx) chuno.' });
  let name = 'proceedings.pdf';
  try { name = decodeURIComponent(String(req.headers['x-filename'] || name)).replace(/[^\w .()\-]/g, '_').slice(0, 120); } catch (e) { /* keep default */ }
  const job = PR.start(buf, name);
  log(req.user.username, 'proceedings_check', `${name} (${Math.round(buf.length / 1024)} KB)`);
  res.json({ id: job.id });
});
app.get('/api/proceedings/check/:id', ANY, (req, res) => {
  const j = PR.get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Yeh check nahi mila (server restart ho gaya ho sakta hai). Dobara upload karo.' });
  res.json(PR.view(j));
});

// ---------- Paid delegates' names vs proceedings vs DCE CRM ----------
const NC = require('./lib/namecheck');
const ncCsv = new Map(); // token -> { at, text } : the portal CSV is sent first, then the PDF refers to it
app.post('/api/proceedings/names/csv', ANY, express.text({ type: () => true, limit: '10mb' }), (req, res) => {
  const text = typeof req.body === 'string' ? req.body : '';
  if (text.length < 20) return res.status(400).json({ error: 'CSV nahi mili.' });
  try { NC.readPortalCsv(text); } catch (e) { return res.status(400).json({ error: e.message }); }
  for (const [k, v] of ncCsv) if (Date.now() - v.at > 3600e3) ncCsv.delete(k);
  const token = require('crypto').randomBytes(8).toString('hex'); ncCsv.set(token, { at: Date.now(), text });
  res.json({ token });
});
app.get('/api/proceedings/portal/conferences', ANY, async (req, res) => {
  try { res.json(await NC.portalConferences()); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/proceedings/names', ANY, express.raw({ type: () => true, limit: '80mb' }), (req, res) => {
  const conf = String(req.headers['x-conf'] || '').replace(/\D/g, '');
  const c = conf ? null : ncCsv.get(String(req.headers['x-csv'] || ''));
  if (!conf && !c) return res.status(400).json({ error: 'Conference chuno ya CSV upload karo.' });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.slice(0, 5).toString() !== '%PDF-') return res.status(400).json({ error: 'Proceedings ki PDF chuno.' });
  let name = 'proceedings.pdf';
  try { name = decodeURIComponent(String(req.headers['x-filename'] || name)).replace(/[^\w .()\-]/g, '_').slice(0, 120); } catch (e) { /* default */ }
  const job = NC.start(buf, conf ? { conf, includeNoFee: req.headers['x-nofee'] === '1' } : { csv: c.text }, name);
  log(req.user.username, 'proceedings_names', name);
  res.json({ id: job.id });
});
app.get('/api/proceedings/names/:id', ANY, (req, res) => {
  const j = PR.get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Yeh check nahi mila. Dobara upload karo.' });
  res.json(PR.view(j));
});


// ---------- Proceedings Banao (builds the Programme Schedule + Proceedings book: portal + DCE CRM + Gmail + Claude) ----------
const PB = require('./lib/procbuild');
const pbId = (req) => Number(req.params.id) || 0;
const pbErr = (res, e) => res.status(400).json({ error: e.message });
app.get('/api/procbuild/projects', ANY, (req, res) => res.json({ projects: PB.listProjects(), presets: PB.presetList(), gmail: GM.configured(), claude: !!process.env.ANTHROPIC_API_KEY }));
app.post('/api/procbuild/project', MGR, (req, res) => { try { const id = PB.create(String(req.body.name || ''), String(req.body.preset || ''), req.user.username); res.json({ id }); } catch (e) { pbErr(res, e); } });
app.get('/api/procbuild/project/:id', ANY, (req, res) => { const p = PB.getProject(pbId(req)); if (!p) return res.status(404).json({ error: 'Project nahi mila.' }); res.json(p); });
app.put('/api/procbuild/project/:id', MGR, express.json({ limit: '25mb' }), (req, res) => { try { PB.saveProject(pbId(req), { name: req.body.name, conf_id: req.body.conf_id, config: req.body.config, people: req.body.people }); log(req.user.username, 'procbuild_save', String(pbId(req))); res.json({ ok: true }); } catch (e) { pbErr(res, e); } });
app.delete('/api/procbuild/project/:id', MGR, (req, res) => { PB.delProject(pbId(req)); log(req.user.username, 'procbuild_delete', String(pbId(req))); res.json({ ok: true }); });
app.post('/api/procbuild/project/:id/:step', MGR, (req, res) => {
  const step = req.params.step;
  if (!['roster', 'gmail', 'generate', 'build'].includes(step)) return res.status(404).json({ error: 'Galat step.' });
  try {
    const b = req.body || {};
    const job = PB.start(step, pbId(req), { conf: String(b.conf || '').replace(/\D/g, ''), includeNoFee: !!b.includeNoFee, onlyPresenters: !!b.onlyPresenters, what: Array.isArray(b.what) ? b.what.filter((x) => ['proceedings', 'programme'].includes(x)) : undefined });
    log(req.user.username, 'procbuild_' + step, String(pbId(req)));
    res.json({ id: job.id });
  } catch (e) { pbErr(res, e); }
});
app.get('/api/procbuild/job/:jid', ANY, (req, res) => { const j = PR.get(req.params.jid); if (!j) return res.status(404).json({ error: 'Job nahi mila (server restart ho gaya ho sakta hai).' }); res.json(PR.view(j)); });
app.get('/api/procbuild/file/:jid/:name', ANY, (req, res) => {
  const f = PB.getFile(req.params.jid, req.params.name); if (!f) return res.status(404).json({ error: 'File nahi mili. Dobara build karo.' });
  res.setHeader('Content-Type', f.type); res.setHeader('Content-Disposition', 'attachment; filename="' + req.params.name.replace(/[^\w.\-]/g, '_') + '"'); res.send(f.buf);
});

app.listen(port, () => { console.log(`CRM Management portal on :${port} ${crm.DEMO ? '(DEMO mode)' : ''}`); if (process.env.SCHEDULER !== '0') E.startScheduler(); setInterval(() => MM.autoRun().catch(() => {}), 60000); setInterval(() => WA.autoRun().catch(() => {}), 60000); setInterval(() => AIC.poll().catch(() => {}), 120000); setInterval(() => GM.poll().catch(() => {}), 60000); setInterval(() => CL.autoRun().catch((e) => log('closure', 'closure_error', e.message)), 600000); setInterval(() => AS.autoAssign().catch((e) => log('auto-assign', 'assign_error', e.message)), 60000); });
