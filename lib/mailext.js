// Replies to mails sent through Mailmeteor (outside the portal). A small Google Apps Script in each mailbox pushes REAL replies here;
// the portal stores them and Mail Meter Check treats them like DC Mail replies. Bounces / auto-replies / system mail are dropped here.
const crypto = require('crypto');
const { db, log } = require('./db');
const AS = require('./assign');
db.exec('CREATE TABLE IF NOT EXISTS ext_replies (msg_id TEXT PRIMARY KEY, mailbox TEXT, email TEXT, name TEXT, subject TEXT, snippet TEXT, at TEXT, added TEXT DEFAULT CURRENT_TIMESTAMP)');
// Automatic replies (out of office / vacation / mailbox full ...) seen in the care@ mailboxes. Kept only so Mail Meter Check can tell that a
// Delhi Crest Mail "reply" was really an auto-reply and must NOT get the Interested / Send Invitation Letter tasks.
db.exec('CREATE TABLE IF NOT EXISTS auto_replies (msg_id TEXT PRIMARY KEY, mailbox TEXT, email TEXT, subject TEXT, snippet TEXT, why TEXT, at TEXT, added TEXT DEFAULT CURRENT_TIMESTAMP)');
db.exec('CREATE INDEX IF NOT EXISTS auto_replies_email ON auto_replies(email)');

const BAD_FROM = /(mailer-daemon|postmaster|no-?reply|donotreply|do-not-reply|bounce|notifications?@|alert|watchdog|mailchimp|mailmeteor)/i;
const BAD_SUBJECT = /(undeliverable|delivery (status|failure)|failure notice|returned mail|automatic reply|auto[- ]?reply|autoreply|out of office|away from (the )?office|vacation|on leave|\[srv\d+\]|daily watchdog|letter of demand|legal notice)/i;
// Auto-reply detection (English + the German/French/Spanish/Italian/Dutch/Portuguese out-of-office subjects that actually arrive)
const AUTO_SUBJECT = /(automatic reply|automatische antwort|auto[- ]?reply|autoreply|auto[- ]?response|automated response|out of (the )?office|ooo\b|away from (the )?office|on vacation|on leave|on holiday|abwesend|abwesenheit|nicht im b(ü|ue)ro|r(é|e)ponse automatique|absence du bureau|respuesta autom(á|a)tica|fuera de la oficina|risposta automatica|fuori ufficio|automatisch antwoord|afwezig|resposta autom(á|a)tica|mailbox (is )?full|delivery delayed)/i;
const AUTO_BODY = /(i('m| am) (currently )?(out of (the )?office|away|on (annual |overseas |medical |maternity |sick |study )?(leave|vacation|holidays?)) (from|until|till|upto|up to|through|and will|with limited|due to)\b|i('m| am) (currently )?out of (the )?office|will (be )?(back|return)(ing)? (to the office )?on|upon my return|until my return|after my return|limited access to (my )?e-?mail|your (e-?mail|message|mail) (will|is) (not|automatically) (be )?forwarded|this is an auto(matic|mated)?[- ]?(generated )?(reply|response|message)|auto[- ]?reply|mailbox is (currently )?full|nicht im b(ü|ue)ro|bin (bis|ab) .{0,40}(nicht erreichbar|wieder erreichbar|abwesend)|wird nicht weitergeleitet|außer haus|ausser haus|je suis absent|estar(é|e) fuera)/i;
// a real person who is interested may still mention leave - then only the subject / mail headers decide, never the text
const REAL_INTENT = /\b(interested|willing|i agree|agreed|i accept|accepted|happy to (join|participate|accept)|please send|kindly send|register|registration|confirm my|my (correct|updated) (designation|affiliation|details))\b/i;
const AUTO_HEADERS = (h) => {
  const g = (k) => String((h && (typeof h.get === 'function' ? h.get(k) : h[k])) || '').toLowerCase();
  if (/auto-(replied|generated|notified)/.test(g('auto-submitted'))) return 'Auto-Submitted header';
  if (g('x-autoreply') || g('x-autorespond') || g('x-autoresponder')) return 'X-Autoreply header';
  if (/auto[_-]?reply/.test(g('precedence'))) return 'Precedence: auto_reply';
  return '';
};
// Returns a reason string when the mail is an automatic reply, '' when it looks like a real person's reply.
function autoReason(subject, text, headers) {
  const hd = AUTO_HEADERS(headers); if (hd) return hd;
  if (AUTO_SUBJECT.test(String(subject || ''))) return 'Subject: ' + String(subject).slice(0, 80);
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t && t.length < 1500 && AUTO_BODY.test(t) && !REAL_INTENT.test(t)) return 'Text: ' + t.slice(0, 80);
  return '';
}
function noteAuto(it, why) {
  const email = String(it.from || '').trim().toLowerCase(), id = String(it.msgId || '').slice(0, 120), t = new Date(it.at).getTime();
  if (!id || !email || !t) return 0;
  return db.prepare('INSERT OR IGNORE INTO auto_replies(msg_id,mailbox,email,subject,snippet,why,at) VALUES(?,?,?,?,?,?,?)')
    .run(id, String(it.mailbox || '').slice(0, 80), email, String(it.subject || '').slice(0, 200), String(it.snippet || '').replace(/\s+/g, ' ').slice(0, 400), String(why || '').slice(0, 120), new Date(t).toISOString()).changes;
}
// Was the reply of <email> at <at> only an automatic reply? Yes when an auto-reply from that address arrived within 12 h of it and
// no REAL reply from the same address has arrived since then (a real reply later still gets its tasks).
function autoReplyFor(email, at) {
  const em = String(email || '').trim().toLowerCase(), t = new Date(at).getTime();
  if (!em || !t) return null;
  const a = db.prepare('SELECT * FROM auto_replies WHERE email=? AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 1')
    .get(em, new Date(t - 12 * 3600e3).toISOString(), new Date(t + 12 * 3600e3).toISOString());
  if (!a) return null;
  const real = db.prepare('SELECT 1 FROM ext_replies WHERE email=? AND at >= ? LIMIT 1').get(em, new Date(t - 12 * 3600e3).toISOString());
  return real ? null : a;
}
const recentAuto = (days) => db.prepare("SELECT * FROM auto_replies WHERE at > datetime('now', ?) ORDER BY at DESC LIMIT 500").all('-' + Math.min(60, Math.max(1, +days || 7)) + ' days');
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function key() {
  let k = AS.getSetting('mm_ingest_key', '');
  if (!k) { k = crypto.randomBytes(24).toString('hex'); AS.setSetting('mm_ingest_key', k); }
  return k;
}
function keyOk(got) {
  const want = key(), g = String(got || '');
  return g.length === want.length && crypto.timingSafeEqual(Buffer.from(g), Buffer.from(want));
}
function ingest(items) {
  const own = /@(edwinepc\.com|edwin\.co\.in|edwinincorp\.com|edwincorp\.com)$/i;
  const ins = db.prepare('INSERT OR IGNORE INTO ext_replies(msg_id,mailbox,email,name,subject,snippet,at) VALUES(?,?,?,?,?,?,?)');
  let added = 0, skipped = 0;
  for (const it of (Array.isArray(items) ? items : []).slice(0, 200)) {
    const email = String(it.from || '').trim().toLowerCase(), id = clean(it.msgId, 120);
    const t = new Date(it.at).getTime();
    if (!id || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !t || BAD_FROM.test(email) || own.test(email)) { skipped++; continue; }
    const why = autoReason(it.subject, it.snippet, it.headers);
    if (why) { noteAuto({ ...it, from: email, msgId: id }, why); skipped++; continue; } // auto-reply: remembered, but never treated as a reply
    if (BAD_SUBJECT.test(String(it.subject || ''))) { skipped++; continue; }
    added += ins.run(id, clean(it.mailbox, 80), email, clean(it.name, 80), clean(it.subject, 200), clean(it.snippet, 700), new Date(t).toISOString()).changes;
  }
  if (added) log('mailext', 'mailext_ingest', `${added} new, ${skipped} skipped`);
  return { ok: true, added, skipped };
}
const recent = (days) => db.prepare("SELECT * FROM ext_replies WHERE at > datetime('now', ?) ORDER BY at DESC LIMIT 300").all('-' + Math.min(60, Math.max(1, +days || 7)) + ' days');

// The script the person pastes into each mailbox's Apps Script project. URL + key are filled in by the portal.
function script(baseUrl) {
  return `// Mailmeteor replies -> CRM Portal. Paste in script.google.com (signed in as the care@ mailbox), run setup() once, allow access.
const URL = '${baseUrl}/api/mailmeter/ext-replies';
const KEY = '${key()}';
function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('push').timeBased().everyMinutes(15).create();
  push();
}
function push() {
  const me = Session.getEffectiveUser().getEmail().toLowerCase(), out = [];
  for (const th of GmailApp.search('in:inbox newer_than:2d', 0, 60)) {
    const ms = th.getMessages();
    if (ms.length < 2 || !/@(edwinepc\\.com|edwin\\.co\\.in|edwinincorp\\.com)/i.test(ms[0].getFrom())) continue; // only threads that started with OUR mail
    for (const m of ms.slice(1)) {
      const from = m.getFrom(), em = (from.match(/<([^>]+)>/) || [0, from])[1];
      if (/@(edwinepc\\.com|edwin\\.co\\.in|edwinincorp\\.com)/i.test(em)) continue;
      const body = m.getPlainBody().split('\\n').filter(l => l.trim() && l.charAt(0) !== '>').join(' ');
      out.push({ mailbox: me, msgId: m.getId(), from: em, name: from.replace(/<.*>/, '').replace(/"/g, '').trim(), subject: m.getSubject(), snippet: body.split(/On .{5,60} wrote:/)[0].slice(0, 600), at: m.getDate().toISOString() });
    }
  }
  if (!out.length) return;
  UrlFetchApp.fetch(URL, { method: 'post', contentType: 'application/json', headers: { 'x-ingest-key': KEY }, payload: JSON.stringify(out), muteHttpExceptions: true });
}
`;
}
module.exports = { ingest, recent, keyOk, key, script, autoReason, noteAuto, autoReplyFor, recentAuto };
