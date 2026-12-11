// Check Proceedings: reads a proceedings PDF / DOCX, measures what can be measured (pages, size, margins, fonts, images,
// blank pages) and asks Claude to find mistakes, say what the book contains and whether it is print ready.
// Needs ANTHROPIC_API_KEY in .env (set it with setclaudekey.sh). Model: CLAUDE_MODEL (default claude-sonnet-5-5).
const crypto = require('crypto');

const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const CHUNK_CHARS = 45000;       // text sent to Claude per call
const CONCURRENCY = 3;
const MM = 25.4 / 72;            // pt -> mm
const SAFE_MARGIN_MM = 10;       // text closer than this to the trim edge is risky in print

// ---------- extraction ----------
async function readPdf(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFStream } = require('pdf-lib');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const view = page.view, w = view[2] - view[0], h = view[3] - view[1];
    const tc = await page.getTextContent();
    const items = tc.items.filter((it) => it.str !== undefined && (it.str.trim() || it.hasEOL));
    // group items into lines by y, left to right
    const rows = [];
    for (const it of items) {
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { y, parts: [] }; rows.push(row); }
      row.parts.push({ x, str: it.str, w: it.width || 0, size: Math.abs(it.transform[0]) || 0 });
    }
    rows.sort((a, b) => b.y - a.y);
    const lines = rows.map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const solid = items.filter((it) => it.str.trim());
    let margins = null;
    if (solid.length) {
      const xs = solid.map((it) => it.transform[4]), xe = solid.map((it) => it.transform[4] + (it.width || 0)), ys = solid.map((it) => it.transform[5]);
      margins = {
        left: Math.min(...xs) * MM, right: (w - Math.max(...xe)) * MM,
        bottom: Math.min(...ys) * MM, top: (h - (Math.max(...ys) + 10)) * MM
      };
    }
    pages.push({ n, w, h, text: lines.join('\n'), chars: lines.join('').length, margins });
    page.cleanup();
  }
  await doc.destroy();

  // fonts and images straight from the PDF objects
  const facts = { fonts: [], notEmbedded: [], images: 0, smallImages: 0, lowestImagePx: null, sizes: {}, encrypted: false };
  try {
    const pdf = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
    for (const p of pdf.getPages()) {
      const { width, height } = p.getSize();
      const key = `${(width * MM).toFixed(0)}x${(height * MM).toFixed(0)} mm`;
      facts.sizes[key] = (facts.sizes[key] || 0) + 1;
    }
    const seen = new Set();
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      const dict = obj instanceof PDFDict ? obj : (obj instanceof PDFRawStream || obj instanceof PDFStream) ? obj.dict : null;
      if (!dict) continue;
      const type = dict.get(PDFName.of('Type'))?.toString();
      if (type === '/FontDescriptor') {
        const name = (dict.get(PDFName.of('FontName'))?.toString() || '').replace('/', '').replace(/^[A-Z]{6}\+/, '');
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const embedded = ['FontFile', 'FontFile2', 'FontFile3'].some((k) => dict.get(PDFName.of(k)));
        facts.fonts.push({ name, embedded });
        if (!embedded) facts.notEmbedded.push(name);
      }
      if (dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
        facts.images++;
        const wpx = Number(dict.get(PDFName.of('Width'))?.toString()), hpx = Number(dict.get(PDFName.of('Height'))?.toString());
        if (wpx && hpx) {
          const m = Math.min(wpx, hpx);
          if (facts.lowestImagePx === null || m < facts.lowestImagePx) facts.lowestImagePx = m;
          if (m < 300 && wpx * hpx > 20000) facts.smallImages++;
        }
      }
    }
  } catch (e) { facts.note = 'Fonts/images ki detail nahi padh paye: ' + e.message; }
  return { kind: 'pdf', pages, facts };
}

async function readDocx(buf) {
  const mammoth = require('mammoth');
  const r = await mammoth.extractRawText({ buffer: buf });
  // a Word file has no fixed pages: split on form feeds if any, else into ~3000 character "pages" only for reference
  const text = r.value || '';
  const parts = text.split('\f').length > 1 ? text.split('\f') : text.match(/[\s\S]{1,3000}/g) || [];
  const pages = parts.map((t, i) => ({ n: i + 1, text: t, chars: t.length, w: 0, h: 0, margins: null }));
  return { kind: 'docx', pages, facts: { fonts: [], notEmbedded: [], images: 0, smallImages: 0, sizes: {}, note: 'Word file hai: page size, margin, fonts aur images ki jaanch sirf PDF me hoti hai.' } };
}

// ---------- measured print facts ----------
function measure(book) {
  const { pages, facts } = book;
  const blank = pages.filter((p) => p.chars < 15).map((p) => p.n); // no text: a cover / full-page picture, or really blank
  const tight = book.kind === 'pdf' ? pages.filter((p) => p.margins && p.chars > 80 && Math.min(p.margins.left, p.margins.right, p.margins.top, p.margins.bottom) < SAFE_MARGIN_MM)
    .map((p) => ({ page: p.n, mm: Math.round(Math.min(p.margins.left, p.margins.right, p.margins.top, p.margins.bottom) * 10) / 10 })) : [];
  const sizeKeys = Object.keys(facts.sizes || {});
  return {
    type: book.kind.toUpperCase(), total_pages: pages.length, page_sizes: facts.sizes, mixed_page_sizes: sizeKeys.length > 1,
    pages_without_text: blank, pages_without_text_note: 'Pehla/aakhri page bina text ka ho to aam taur par cover ki image hoti hai. Beech ke bina text wale page khaali ho sakte hain.', pages_with_text_near_edge: tight.slice(0, 40), pages_with_text_near_edge_count: tight.length, safe_margin_mm: SAFE_MARGIN_MM,
    fonts: facts.fonts, fonts_not_embedded: facts.notEmbedded, images: facts.images, small_images_under_300px: facts.smallImages, small_images_note: 'Sirf pixel size se andaza hai (chhote logo/icons bhi aate hain); asli print quality page par image ke size par nirbhar hai, isliye isse sirf halki chetavni maano.',
    odd_page_count: pages.length % 2 === 1, note: facts.note || null
  };
}

// ---------- Claude ----------
// Errors the owner can fix himself are said in plain Hinglish; the raw reply stays at the end.
function claudeErrorText(status, body) {
  const raw = `(Claude API ${status}: ${String(body).slice(0, 200)})`;
  if (status === 401) return `Claude API key galat hai ya band ho chuki hai. console.anthropic.com se nayi key banao aur server par "bash setclaudekey.sh" chalao. ${raw}`;
  if (status === 403) return `Is Claude API key ko yeh kaam karne ki permission nahi hai. console.anthropic.com par key aur workspace check karo. ${raw}`;
  if (/credit balance/i.test(body)) return `Claude account me credit khatam hai. console.anthropic.com > Billing me credit add karo. ${raw}`;
  if (status === 404 && /model/i.test(body)) return `Claude model "${MODEL()}" nahi mila. .env me CLAUDE_MODEL theek karo ya hata do. ${raw}`;
  return `Claude API ${status}: ${String(body).slice(0, 300)}`;
}

async function claude(system, user, maxTokens = 8000) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY set nahi hai. Server par: bash setclaudekey.sh');
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL(), max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
    });
    if (r.ok) {
      const j = await r.json();
      return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    }
    const body = await r.text().catch(() => '');
    lastErr = new Error(claudeErrorText(r.status, body));
    if (![429, 500, 502, 503, 529].includes(r.status)) break;
    await new Promise((res) => setTimeout(res, 2500 * (attempt + 1)));
  }
  throw lastErr;
}

function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch (e) { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* fall through */ } }
  throw new Error('Claude ka jawab samajh nahi aaya (JSON nahi mila). Dobara try karo.');
}

const STYLE = 'Reply language: simple Hinglish (Roman Hindi mixed with English), short sentences. Quote the original English wording of a mistake exactly, inside the "found" field. Never invent a page number or a mistake: if unsure, leave it out. Output ONLY one JSON object, no markdown.';

const CHUNK_SYSTEM = `You proof-read one part of a conference proceedings book (a printed book of abstracts/papers) for the publisher before it goes to the printer. ${STYLE}
Look for real mistakes only: spelling, grammar, wrong or inconsistent names/dates/conference number/venue/ISBN, repeated paragraphs or duplicate papers, broken sentences or text cut off, leftover template/placeholder text ("Lorem", "XXX", "TBD", "your name"), author/affiliation/email problems, inconsistent headers or footers, wrong or skipped page numbers or serial numbers, missing abstract/keywords, mixed formatting. Do not comment on style or opinions.
JSON shape: {"covers":"1-3 lines: what these pages contain (sections, committee lists, schedule, papers)","papers":[{"page":number,"title":"...","authors":"..."}],"issues":[{"page":number,"severity":"high|medium|low","type":"spelling|grammar|consistency|missing|duplicate|numbering|layout|other","found":"exact text","fix":"what to change"}]}
Severity: high = wrong fact, missing/duplicate content, anything that would embarrass at print; medium = clear spelling/grammar/numbering error; low = small polish.`;

const FINAL_SYSTEM = `You are the final reviewer of a conference proceedings book before printing. You get measured facts about the file and the notes from reviewing every part of the book. ${STYLE}
Decide if the book is print ready. Use ONLY the facts given. Rules: fonts not embedded, mixed page sizes, text very close to the page edge, text-less pages in the middle (first/last text-less page is normally a cover picture), many images of very small pixel size (only a soft warning: this is a rough pixel count, small logos are normal), missing ISBN / copyright / contents page or an odd total page count (for a book printed on both sides) are print problems; a few spelling mistakes are not print problems but must be fixed first.
JSON shape: {"overview":{"title":"","conference":"","dates_venue":"","publisher":"","isbn":"","sections":["short list of parts of the book"],"papers_count":number,"summary":"4-6 lines in Hinglish: what this proceedings contains"},"print_ready":{"verdict":"ready|needs_fixes|not_ready","headline":"one line in Hinglish","must_fix_before_print":["..."],"checklist":[{"item":"e.g. ISBN and copyright page","status":"ok|warn|fail","note":"short"}]},"top_mistakes":["the 5-8 most important mistakes, each with page number"]}
Checklist must cover: front matter (title, ISBN, copyright, preface/messages), contents list vs real pages, page numbering, page size and margins, fonts, images, blank pages, page count for printing, consistency of conference name/number/dates, spelling and grammar overall.`;

function chunkPages(pages) {
  const chunks = []; let cur = [], len = 0;
  for (const p of pages) {
    const t = `=== PAGE ${p.n} ===\n${p.text}\n`;
    if (len + t.length > CHUNK_CHARS && cur.length) { chunks.push(cur); cur = []; len = 0; }
    cur.push(t.length > CHUNK_CHARS ? t.slice(0, CHUNK_CHARS) : t); len += t.length;
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((c) => c.join('\n'));
}

async function pool(items, size, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---------- jobs ----------
const jobs = new Map();
function newJob(name, size) {
  const id = crypto.randomBytes(8).toString('hex');
  const job = { id, name, size, status: 'queued', step: 'Line me', done: 0, total: 1, started: Date.now(), result: null, error: null };
  jobs.set(id, job);
  for (const [k, v] of jobs) if (Date.now() - v.started > 3 * 3600 * 1000) jobs.delete(k);
  return job;
}

async function run(job, buf, filename) {
  try {
    job.status = 'running'; job.step = 'File padh raha hai';
    const isDocx = /\.docx$/i.test(filename) || (buf[0] === 0x50 && buf[1] === 0x4b);
    const isPdf = buf.slice(0, 5).toString() === '%PDF-';
    if (!isPdf && !isDocx) throw new Error('Sirf PDF ya Word (.docx) file chalegi.');
    const book = isPdf ? await readPdf(buf) : await readDocx(buf);
    if (!book.pages.length || book.pages.every((p) => p.chars < 15)) throw new Error('File me padhne layak text nahi mila (shayad scan ki hui image wali PDF hai).');
    const facts = measure(book);
    const chunks = chunkPages(book.pages);
    job.total = chunks.length + 1; job.done = 0; job.step = `Claude ${chunks.length} hisson me check kar raha hai`;
    const parts = await pool(chunks, CONCURRENCY, async (text, i) => {
      const range = text.match(/=== PAGE (\d+) ===/g) || [];
      const first = (range[0] || '').match(/\d+/)?.[0], last = (range[range.length - 1] || '').match(/\d+/)?.[0];
      const out = parseJson(await claude(CHUNK_SYSTEM, `Pages ${first}-${last} of ${book.pages.length}:\n\n${text}`));
      job.done++;
      return { first: Number(first), last: Number(last), ...out };
    });
    job.step = 'Final report bana raha hai';
    const seenIssue = new Set();
    const issues = parts.flatMap((p) => (p.issues || []).filter((x) => x && x.found)).filter((x) => { const k = `${x.page}|${String(x.found).trim().toLowerCase()}`; if (seenIssue.has(k)) return false; seenIssue.add(k); return true; });
    const papers = parts.flatMap((p) => p.papers || []);
    const digest = parts.map((p) => `Pages ${p.first}-${p.last}: ${p.covers || ''}`).join('\n');
    const topIssues = issues.filter((x) => x.severity === 'high').slice(0, 40).map((x) => `p${x.page} [${x.type}] ${x.found} -> ${x.fix}`).join('\n');
    const final = parseJson(await claude(FINAL_SYSTEM,
      `MEASURED FACTS:\n${JSON.stringify(facts, null, 1)}\n\nFILE NAME: ${filename}\nTOTAL PAGES: ${book.pages.length}\nPAPERS FOUND: ${papers.length}\n\nWHAT EACH PART CONTAINS:\n${digest}\n\nPAPER LIST (first 80):\n${papers.slice(0, 80).map((p) => `p${p.page} ${p.title} - ${p.authors}`).join('\n')}\n\nSERIOUS MISTAKES FOUND SO FAR:\n${topIssues || '(none)'}\n\nNUMBER OF MISTAKES BY SEVERITY: high ${issues.filter((x) => x.severity === 'high').length}, medium ${issues.filter((x) => x.severity === 'medium').length}, low ${issues.filter((x) => x.severity === 'low').length}`, 6000));
    job.done++;
    const rank = { high: 0, medium: 1, low: 2 };
    issues.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || (a.page || 0) - (b.page || 0));
    job.result = { file: filename, pages: book.pages.length, facts, overview: final.overview || {}, print_ready: final.print_ready || {}, top_mistakes: final.top_mistakes || [], issues, papers, model: MODEL() };
    job.status = 'done'; job.step = 'Ho gaya';
  } catch (e) { job.status = 'error'; job.error = e.message; }
}

function start(buf, filename) { const job = newJob(filename, buf.length); run(job, buf, filename); return job; }
const get = (id) => jobs.get(id);
const view = (j) => j && ({ id: j.id, name: j.name, status: j.status, step: j.step, done: j.done, total: j.total, seconds: Math.round((Date.now() - j.started) / 1000), error: j.error, result: j.result });

module.exports = { start, get, view, newJob, readPdf, measure, chunkPages, parseJson, claude, pool };
