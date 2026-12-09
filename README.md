# CRM Management Portal
Modules: Dashboard, Task Closer (per-task email/letter/WhatsApp action), Outbox/Approvals, Action Rules,
Workflow Analysis, Email Analysis (+ CRM updates after approval), Activity Log, Users (admin/manager/executive).

## Run
    npm install
    cp .env.example .env   # fill values; export them (e.g. `set -a; . ./.env; set +a`)
    DEMO=1 node server.js  # try with sample data first (prints the admin password on first run)
    node server.js         # live: uses Zoho. Keep DRY_RUN=1 until you have tested.

## Go live checklist
1. Fill Zoho, SMTP and Interakt values. 2. Run with DRY_RUN=1, close a test task, check Outbox. 3. Set DRY_RUN=0.
4. Put behind nginx + https, COOKIE_SECURE=1, run with pm2.
Data is in portal.db (SQLite). Back it up.

## Added: Macros, Automations, Scheduler, Task Assignment, Learning
- **Macros** tab: a saved set of steps (update fields → assign → note → follow-up task → email/letter/WhatsApp → close). Run by hand from Task Closer ("Run macro", with Preview).
- **Automations**: condition (subject/group text, status, overdue days) + macro + mode (Preview → Ask approval → Automatic) + schedule (daily at IST times / every N minutes / manual). Each task is handled once per automation. Set `SCHEDULER=0` to disable the timer.
- **Auto Approvals**: actions queued by automations in "Ask approval" mode.
- **Task Assignment**: employee roster (Active/Inactive, sync from Zoho), rules by subject/group, least-loaded assignment. Only tasks still owned by the configured "unassigned owner" are touched; tasks owned by others are never changed; inactive staff's tasks are only reassigned on your click; unmatched tasks wait for your decision.
- **Learning**: repeating a manual macro run or assignment 3+ times produces a rule suggestion; nothing is created without your click.

## Added: Proceedings Banao (Programme Schedule + Conference Proceedings)
Tab **Proceedings Banao** (group "Proceedings"). One project per conference; settings (name, dates, venue, theme, ISBN, reference prefix, committees, messages…) and the people list are stored in SQLite (`pb_projects`).
1. **Roster**: delegates from the conference portal API (same feed and `PROOFCHECK_TOKEN` as Check Proceedings) + designation from Zoho CRM Contacts (Designation, Department, University/Organisation, city, state, country -> "Post, Department, Institution, City, State, India"). Anything you edit by hand is kept when you run the roster again.
2. **Abstracts**: "Gmail me asli abstract dhoondho" reads the connected care@ mailboxes (read-only) for mails from each delegate and takes the abstract (Claude extracts it when `ANTHROPIC_API_KEY` is set, otherwise a plain-text rule). "Missing abstracts Claude se banao" writes sample abstracts only for people without one; they are tagged "Claude ne banaya".
3. **Build**: Word (.docx) + PDF of the Proceedings (cover, copyright, messages, committees, About/Vision, TOC with reference numbers and page numbers, abstracts; paid delegates first) and of the Programme Schedule (Day 1 long slots for the first N people, other days short slots). PDF is drawn with pdfkit built-in fonts (Latin only: Hindi etc. shows only in the Word file; the portal lists such people). The Word TOC page numbers are PAGEREF fields: click Yes when Word asks to update fields.
Preset: `lib/presets/maldives51.json` (Maldives 51st settings, committees and 8 messages). Needs `npm install` (adds `docx`).
