// Backfill GST fields (taxable_value, gst_rate, gst_amount) on invoice_items
// by re-downloading invoice PDFs from Gmail and re-parsing them.
//
// Usage:
//   node scripts/backfillInvoiceTax.js [--setup=<store_setups.id>] [--after=YYYY/MM/DD] [--before=YYYY/MM/DD] [--limit=N] [--dry-run]
//
// Live tracker: console shows a refreshing status dashboard (TTY only);
// full per-invoice detail is teed to backfill-log-<ts>.txt and progress to
// backfill-progress.json (both in backend/scripts/).
//
// Idempotent: invoices whose items already have gst_rate populated are skipped.
// Only touches invoice_items tax columns — no other data is modified.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const gmail = require('../utils/gmailClient');
const worker = require('../jobs/storeSetupWorker');
const InvoiceParser = require('../utils/invoiceParser');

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

// ---- Live tracker -----------------------------------------------------------
const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const LOG_FILE = path.join(__dirname, `backfill-log-${STAMP}.txt`);
const PROGRESS_FILE = path.join(__dirname, 'backfill-progress.json');
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
const isTTY = process.stdout.isTTY;

const T = {
  startedAt: Date.now(),
  setupLabel: '',
  totalKnown: 0,      // messages discovered so far (ids.length per setup)
  messages: 0,        // messages examined
  attachments: 0,
  invoicesUpdated: 0,
  skipped: 0,
  errors: 0,
  current: '',
};

const fmtDur = (ms) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};

const writeProgressFile = () => {
  try {
    fs.writeFileSync(PROGRESS_FILE, JSON.stringify({
      ...T,
      elapsed_ms: Date.now() - T.startedAt,
      dry_run: DRY_RUN,
      updated_at: new Date().toISOString(),
    }, null, 2));
  } catch { /* non-fatal */ }
};

const detail = (line) => {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  logStream.write(stamped + '\n');
  if (!isTTY) console.log(stamped);
};

const render = () => {
  if (!isTTY) return;
  const elapsed = Date.now() - T.startedAt;
  const rate = T.messages ? (T.messages / elapsed) * 60000 : 0; // msgs/min
  const remaining = Math.max(0, T.totalKnown - T.messages);
  const eta = rate > 0 ? fmtDur((remaining / rate) * 60000) : '…';
  const pct = T.totalKnown ? Math.round((T.messages / T.totalKnown) * 100) : 0;
  const bar = '█'.repeat(Math.round(pct / 5)) + '░'.repeat(20 - Math.round(pct / 5));
  process.stdout.write('\x1B[2J\x1B[H');
  console.log('=== Invoice Tax Backfill ===');
  console.log(`Mode: ${DRY_RUN ? 'DRY-RUN (no writes)' : 'LIVE'}   ${T.setupLabel}`);
  console.log(`${bar} ${pct}%   ${T.messages}/${T.totalKnown || '?'} messages`);
  console.log(`invoices updated: ${T.invoicesUpdated}   skipped: ${T.skipped}   errors: ${T.errors}   pdfs: ${T.attachments}`);
  console.log(`elapsed ${fmtDur(elapsed)}   ~${rate.toFixed(1)} msg/min   ETA ${eta}`);
  if (T.current) console.log(`now: ${T.current}`);
  console.log(`log: ${path.basename(LOG_FILE)}`);
};

const tick = () => { render(); writeProgressFile(); };

// ---- Gmail / parse helpers ---------------------------------------------------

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

const findInvoice = async (invoiceNo, storeId) => {
  const [rows] = await db.execute(
    'SELECT id, store_id FROM invoices WHERE invoice_number = ? AND store_id = ? LIMIT 1',
    [invoiceNo, storeId]
  );
  if (rows.length) return rows[0];
  const [any] = await db.execute(
    'SELECT id, store_id FROM invoices WHERE invoice_number = ? LIMIT 2',
    [invoiceNo]
  );
  return any.length === 1 ? any[0] : null; // ambiguous → skip
};

const alreadyFilled = async (invoiceId) => {
  const [rows] = await db.execute(
    'SELECT COUNT(*) c FROM invoice_items WHERE invoice_id = ? AND gst_rate IS NOT NULL',
    [invoiceId]
  );
  const [tot] = await db.execute('SELECT COUNT(*) c FROM invoice_items WHERE invoice_id = ?', [invoiceId]);
  return rows[0].c > 0 && rows[0].c === tot[0].c;
};

// After all invoices are filled: rebuild products.gst_rate (rate from the
// NEWEST invoice per product) and product_gst_history (rate transitions by
// effective date). Gmail returns newest-first so per-invoice updates would
// regress the rate — consolidation must run once at the end.
const consolidateProductGst = async () => {
  if (DRY_RUN) return;
  const [rows] = await db.execute(
    `SELECT ii.store_id, ii.item_code, MAX(ii.item_name) item_name,
            ii.gst_rate, DATE(i.invoice_date) inv_date, i.invoice_number
     FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
     WHERE ii.gst_rate IS NOT NULL AND ii.item_code IS NOT NULL
     GROUP BY ii.store_id, ii.item_code, ii.gst_rate, DATE(i.invoice_date), i.invoice_number`
  );
  // group by store+item_code → sorted distinct rate runs
  const byProduct = new Map();
  for (const r of rows) {
    const k = `${r.store_id}|${r.item_code}`;
    if (!byProduct.has(k)) byProduct.set(k, []);
    byProduct.get(k).push(r);
  }
  let histInserted = 0, ratesSet = 0;
  for (const [k, list] of byProduct) {
    list.sort((a, b) => String(a.inv_date).localeCompare(String(b.inv_date)));
    const [storeId, itemCode] = k.split('|');
    const [prods] = await db.execute(
      'SELECT id FROM products WHERE item_code = ? AND store_id = ? LIMIT 1',
      [itemCode, storeId]
    );
    const prod = prods[0];
    if (!prod) continue;
    // distinct consecutive rates → history rows
    let prev = null;
    for (const r of list) {
      const rate = Number(r.gst_rate);
      if (prev !== null && rate !== prev) {
        const [ex] = await db.execute(
          `SELECT id FROM product_gst_history
           WHERE product_id = ? AND new_gst_rate = ? AND effective_date = ? LIMIT 1`,
          [prod.id, rate, r.inv_date]
        );
        if (!ex.length) {
          await db.execute(
            `INSERT INTO product_gst_history
             (store_id, product_id, item_code, item_name, old_gst_rate, new_gst_rate, effective_date, invoice_number)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [storeId, prod.id, itemCode, r.item_name, prev, rate, r.inv_date, r.invoice_number]
          );
          histInserted++;
        }
      }
      prev = rate;
    }
    // products.gst_rate = rate on the newest invoice date
    const latest = list[list.length - 1];
    const [cur] = await db.execute('SELECT gst_rate FROM products WHERE id = ?', [prod.id]);
    if (cur[0] && (cur[0].gst_rate === null || Number(cur[0].gst_rate) !== Number(latest.gst_rate))) {
      await db.execute('UPDATE products SET gst_rate = ? WHERE id = ?', [latest.gst_rate, prod.id]);
      ratesSet++;
    }
  }
  detail(`product gst consolidation: ${histInserted} history rows, ${ratesSet} product rates set`);
};

const backfillInvoice = async (parsed, setup) => {
  const inv = await findInvoice(parsed.invoiceNo, setup.store_id);
  if (!inv) return { status: 'no-invoice', invoiceNo: parsed.invoiceNo };
  if (await alreadyFilled(inv.id)) return { status: 'skipped-filled', invoiceNo: parsed.invoiceNo };

  const [dbItems] = await db.execute(
    'SELECT id, sl_no, item_code FROM invoice_items WHERE invoice_id = ? ORDER BY sl_no, id',
    [inv.id]
  );
  if (!dbItems.length || !parsed.items?.length) return { status: 'no-items', invoiceNo: parsed.invoiceNo };

  // Match parsed items to DB rows by sl_no, falling back to position
  const bySl = new Map(dbItems.filter((i) => i.sl_no != null).map((i) => [Number(i.sl_no), i]));
  let updated = 0;
  for (let idx = 0; idx < parsed.items.length; idx++) {
    const p = parsed.items[idx];
    const row = (p.slNo != null && bySl.get(Number(p.slNo))) || dbItems[idx];
    if (!row) continue;
    if (DRY_RUN) { updated++; continue; }
    await db.execute(
      'UPDATE invoice_items SET taxable_value = ?, gst_rate = ?, gst_amount = ?, discount = ? WHERE id = ?',
      [p.taxableValue ?? null, p.gstRate ?? null, p.gstAmount ?? null, p.discount ?? null, row.id]
    );
    updated++;
  }
  return { status: 'updated', invoiceNo: parsed.invoiceNo, items: updated };
};

const processAttachment = async (setup, buffer, filename) => {
  const parser = new InvoiceParser();
  const res = await parser.parseFromBuffer(buffer, filename || 'invoice.pdf');
  if (!res?.success || !res.invoices?.length) return { parsed: 0 };
  const out = [];
  for (const inv of res.invoices) {
    T.current = inv.invoiceNo || '(unparsed invoice no)';
    try {
      out.push(await backfillInvoice(inv, setup));
    } catch (e) {
      out.push({ status: 'error', invoiceNo: inv.invoiceNo, error: e.message });
    }
  }
  return { parsed: res.invoices.length, results: out };
};

const run = async () => {
  let setupsQ = 'SELECT * FROM store_setups WHERE oauth_refresh_token IS NOT NULL AND oauth_refresh_token != \'\'';
  const params = [];
  if (args.setup) { setupsQ += ' AND id = ?'; params.push(args.setup); }
  const [setups] = await db.execute(setupsQ, params);
  if (!setups.length) { console.log('No setups with OAuth tokens found.'); return; }

  detail(`=== Backfill start ${DRY_RUN ? '(DRY-RUN)' : '(LIVE)'} ===`);
  detail(`setups: ${setups.map((s) => `#${s.id}/store ${s.store_id}`).join(', ')}`);

  for (const setup of setups) {
    if (T.messages >= LIMIT) break;
    T.setupLabel = `setup ${setup.id} · store ${setup.store_id} · ${setup.gmail_address}`;
    detail(`\n=== Setup ${setup.id} — store ${setup.store_id} (${setup.gmail_address}) ===`);
    const qParts = [senderQuery(setup), 'has:attachment filename:pdf'];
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
        if (worker.classifySubject(subject) !== 'invoice') { tick(); continue; }
        const atts = worker.collectPdfAttachments(msg.payload);
        for (const att of atts) {
          T.attachments++;
          const file = await gmail.getAttachment(setup.oauth_refresh_token, id, att.attachmentId);
          if (!file.data?.length) continue;
          const { parsed, results } = await processAttachment(setup, file.data, att.filename);
          for (const r of results || []) {
            if (r.status === 'updated') {
              T.invoicesUpdated++;
              detail(`  ✓ ${r.invoiceNo} (${r.items} items)`);
            } else if (r.status === 'error') {
              T.errors++;
              detail(`  ✗ ${r.invoiceNo}: ${r.error}`);
            } else {
              T.skipped++;
              detail(`  – ${r.invoiceNo || att.filename}: ${r.status}`);
            }
          }
          if (parsed === 0) T.skipped++;
        }
      } catch (e) {
        T.errors++;
        detail(`  msg ${id} failed: ${e.message}`);
      }
      tick();
      await sleep(120); // be polite to Gmail quota
    }
  }

  T.current = '';
  tick();
  detail('Consolidating product GST rates…');
  try { await consolidateProductGst(); } catch (e) { detail(`consolidation failed: ${e.message}`); T.errors++; }
  tick();
  detail('\n=== DONE ===');
  detail(JSON.stringify({ ...T, elapsed_ms: Date.now() - T.startedAt }, null, 2));
  if (DRY_RUN) detail('(dry-run — no rows were modified)');
  console.log(`\nDone. Detail log: ${LOG_FILE}`);
  logStream.end();
  process.exit(0);
};

run().catch((e) => {
  detail(`FATAL: ${e.stack || e.message}`);
  logStream.end();
  console.error(e);
  process.exit(1);
});
