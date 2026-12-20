// Re-parse credit-note PDFs from Gmail to fill `items` on credit_notes rows
// where item extraction originally failed (items = '[]').
//
// Usage:
//   node scripts/reparseEmptyCreditNotes.js [--setup=<id>] [--after=YYYY/MM/DD] [--before=YYYY/MM/DD] [--limit=N] [--dry-run]
//
// Matches parsed entries to DB rows by credit_note_number + return_date + store.
// Only fills rows whose items are still empty — idempotent.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pdf = require('pdf-parse');
const db = require('../config/database');
const gmail = require('../utils/gmailClient');
const worker = require('../jobs/storeSetupWorker');
const CreditNoteParser = require('../utils/creditNoteParser');

const RECEIPT_SENDERS = [
  'receipt@mongini.in', 'receipt1@mongini.in', 'receipt2@mongini.in',
  'receipt3@mongini.in', 'receipt4@mongini.in', 'receipt5@mongini.in',
  'receipt6@mongini.in',
];

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const DRY_RUN = !!args['dry-run'];
const LIMIT = args.limit ? parseInt(args.limit, 10) : Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isTTY = process.stdout.isTTY;

// ---- progress ---------------------------------------------------------------
const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const LOG_FILE = path.join(__dirname, `cn-reparse-log-${STAMP}.txt`);
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
const T = { startedAt: Date.now(), messages: 0, pdfs: 0, cnParsed: 0, rowsFilled: 0, skipped: 0, errors: 0, totalKnown: 0, current: '' };

const detail = (line) => {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  logStream.write(stamped + '\n');
  if (!isTTY) console.log(stamped);
};
const render = () => {
  if (!isTTY) return;
  const el = Date.now() - T.startedAt;
  process.stdout.write('\x1B[2J\x1B[H');
  console.log('=== Credit Note Re-parse (empty items) ===');
  console.log(`Mode: ${DRY_RUN ? 'DRY-RUN' : 'LIVE'}   msgs ${T.messages}/${T.totalKnown || '?'}   pdfs ${T.pdfs}   CNs parsed ${T.cnParsed}`);
  console.log(`rows filled: ${T.rowsFilled}   skipped: ${T.skipped}   errors: ${T.errors}   elapsed ${Math.floor(el / 1000)}s`);
  if (T.current) console.log(`now: ${T.current}`);
};
const tick = () => render();

// ---- helpers ----------------------------------------------------------------
const senderQuery = (setup) => {
  const senders = new Set(RECEIPT_SENDERS);
  if (setup.sender_email) senders.add(String(setup.sender_email).toLowerCase());
  let extra = [];
  try { extra = JSON.parse(setup.extra_senders || '[]'); } catch { extra = []; }
  for (const e of Array.isArray(extra) ? extra : []) {
    const v = String(e || '').trim().toLowerCase();
    if (v) senders.add(v);
  }
  return `{${[...senders].map((s) => `from:${s}`).join(' ')}}`;
};

const dstr = (d) => (d ? String(d).slice(0, 10) : null);

// key: store|cn|returnDate → row id (only rows still missing items)
let targetMap = new Map();
const loadTargets = async () => {
  const [rows] = await db.execute(
    `SELECT id, store_id, credit_note_number, return_date, date
     FROM credit_notes
     WHERE items NOT LIKE '%taxRate%' AND items NOT LIKE '%taxable%'`
  );
  targetMap = new Map();
  for (const r of rows) {
    targetMap.set(`${r.store_id}|${r.credit_note_number}|${dstr(r.return_date)}`, r.id);
  }
  detail(`target rows with empty items: ${rows.length}`);
};

const findTarget = async (cnNumber, returnDate, storeId) => {
  const key = `${storeId}|${cnNumber}|${dstr(returnDate)}`;
  if (targetMap.has(key)) return targetMap.get(key);
  // fallback 1: same cn+date on any store, only if unambiguous
  const [rows] = await db.execute(
    `SELECT id, store_id FROM credit_notes
     WHERE credit_note_number = ? AND return_date <=> ? AND (items NOT LIKE '%taxRate%' AND items NOT LIKE '%taxable%')`,
    [cnNumber, returnDate ? dstr(returnDate) : null]
  );
  const ids = [...new Set(rows.map((r) => r.id))];
  if (ids.length === 1) return ids[0];
  // fallback 2: same cn on the setup's store regardless of date — the parser's
  // returnDate can differ from the stored return_date by a day. CN numbers are
  // unique per document, so an empty-items row with this number is unambiguous.
  const [rows2] = await db.execute(
    `SELECT id FROM credit_notes
     WHERE credit_note_number = ? AND store_id = ? AND (items NOT LIKE '%taxRate%' AND items NOT LIKE '%taxable%')`,
    [cnNumber, storeId]
  );
  if (rows2.length === 1) return rows2[0].id;
  // fallback 3: same cn on ANY store regardless of date — the mailbox is shared
  // across stores, so a doc for R3309 can appear while scanning setup 806.
  const [rows3] = await db.execute(
    `SELECT id FROM credit_notes
     WHERE credit_note_number = ? AND (items NOT LIKE '%taxRate%' AND items NOT LIKE '%taxable%')`,
    [cnNumber]
  );
  return rows3.length === 1 ? rows3[0].id : null;
};

const fillRow = async (rowId, entry) => {
  if (DRY_RUN) return true;
  await db.execute(
    `UPDATE credit_notes SET items = ?, total_items = ? WHERE id = ?`,
    [JSON.stringify(entry.items || []), entry.totalItems ?? (entry.items || []).length, rowId]
  );
  return true;
};

const processPdf = async (setup, buffer) => {
  const pdfData = await pdf(buffer);
  const parser = new CreditNoteParser();
  const res = parser.parseFromText(pdfData.text);
  if (!res?.success || !res.creditNotes?.length) return { entries: 0 };
  let filled = 0;
  for (const entry of res.creditNotes) {
    T.cnParsed++;
    T.current = entry.creditNoteNumber || '(no cn no)';
    if (!entry.items?.length) { T.skipped++; continue; }
    try {
      const rowId = await findTarget(entry.creditNoteNumber, entry.returnDate || entry.date, setup.store_id);
      if (!rowId) { T.skipped++; continue; }
      await fillRow(rowId, entry);
      T.rowsFilled++;
      detail(`  ✓ ${entry.creditNoteNumber} ret ${dstr(entry.returnDate)} → ${entry.items.length} items${DRY_RUN ? ' (dry)' : ''}`);
    } catch (e) {
      T.errors++;
      detail(`  ✗ ${entry.creditNoteNumber}: ${e.message}`);
    }
  }
  return { entries: res.creditNotes.length, filled };
};

const run = async () => {
  await loadTargets();
  if (!targetMap.size) { console.log('Nothing to do — all credit notes have items.'); return; }

  let setupsQ = 'SELECT * FROM store_setups WHERE oauth_refresh_token IS NOT NULL AND oauth_refresh_token != \'\'';
  const params = [];
  if (args.setup) { setupsQ += ' AND id = ?'; params.push(args.setup); }
  const [setups] = await db.execute(setupsQ, params);
  if (!setups.length) { console.log('No setups with OAuth tokens.'); return; }

  for (const setup of setups) {
    if (T.messages >= LIMIT) break;
    detail(`\n=== Setup ${setup.id} — store ${setup.store_id} (${setup.gmail_address}) ===`);
    const qParts = [
      senderQuery(setup),
      'has:attachment filename:pdf',
      '{subject:"credit note" subject:"crdr"}',
    ];
    if (args.after) qParts.push(`after:${args.after}`);
    if (args.before) qParts.push(`before:${args.before}`);
    const q = qParts.join(' ');
    detail(`Query: ${q}`);

    let ids;
    try {
      ids = await gmail.listMessageIds(setup.oauth_refresh_token, q);
    } catch (e) {
      detail(`  listMessageIds failed: ${e.message}`);
      T.errors++;
      continue;
    }
    T.totalKnown += ids.length;
    detail(`  ${ids.length} candidate messages`);
    tick();

    for (const id of ids) {
      if (T.messages >= LIMIT) break;
      T.messages++;
      T.current = `msg ${id}`;
      try {
        const msg = await gmail.getMessageFull(setup.oauth_refresh_token, id);
        const subject = (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === 'subject')?.value || '';
        if (worker.classifySubject(subject) !== 'crdr') { tick(); continue; }
        const atts = worker.collectPdfAttachments(msg.payload);
        for (const att of atts) {
          T.pdfs++;
          const file = await gmail.getAttachment(setup.oauth_refresh_token, id, att.attachmentId);
          if (!file.data?.length) continue;
          await processPdf(setup, file.data);
        }
      } catch (e) {
        T.errors++;
        detail(`  msg ${id} failed: ${e.message}`);
      }
      tick();
      await sleep(120);
    }
  }

  T.current = '';
  tick();
  detail('\n=== DONE ===');
  detail(JSON.stringify({ ...T, elapsed_ms: Date.now() - T.startedAt }, null, 2));
  if (DRY_RUN) detail('(dry-run — no rows were modified)');
  console.log(`\nDone. Log: ${LOG_FILE}`);
  logStream.end();
  process.exit(0);
};

run().catch((e) => {
  detail(`FATAL: ${e.stack || e.message}`);
  logStream.end();
  console.error(e);
  process.exit(1);
});
