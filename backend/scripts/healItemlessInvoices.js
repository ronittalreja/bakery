// Heal header-only invoice stubs: ROS receipt processing auto-creates invoice
// rows (no invoice_items) when an SR bill arrives before the real invoice PDF.
// The upload dedup then skipped the real PDF forever, so those dates showed
// "Invoice NOT AVAILABLE" on the Sales Timeline.
//
// This script finds invoices with zero items, locates the matching PDF in the
// store's Gmail (receipt senders), re-parses it, and inserts the items via the
// same insertInvoiceRecord path used by uploads (items + products + stock).
//
// Usage:
//   node scripts/healItemlessInvoices.js [--dry-run] [--limit=N]
//
// Idempotent: only touches invoices that still have zero items.

require('dotenv').config();
const db = require('../config/database');
const gmail = require('../utils/gmailClient');
const worker = require('../jobs/storeSetupWorker');
const InvoiceParser = require('../utils/invoiceParser');
const { insertInvoiceRecord } = require('../controllers/invoiceController');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const DRY_RUN = !!args['dry-run'];
const LIMIT = args.limit ? parseInt(args.limit, 10) : Infinity;

const RECEIPT_SENDERS = [
  'receipt@mongini.in', 'receipt1@mongini.in', 'receipt2@mongini.in',
  'receipt3@mongini.in', 'receipt4@mongini.in', 'receipt5@mongini.in',
  'receipt6@mongini.in',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const run = async () => {
  // All item-less invoices, grouped by store
  const [stubs] = await db.execute(`
    SELECT i.id, i.invoice_number, i.invoice_date, i.store_id, i.total_amount,
           DATE(i.invoice_date) AS inv_date
    FROM invoices i
    LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
    WHERE ii.id IS NULL
    ORDER BY i.invoice_date DESC
  `);
  console.log(`Found ${stubs.length} item-less invoice stub(s)`);
  if (!stubs.length) { process.exit(0); }

  const [setups] = await db.execute(
    'SELECT * FROM store_setups WHERE oauth_refresh_token IS NOT NULL AND oauth_refresh_token != \'\''
  );
  const setupByStore = new Map(setups.map((s) => [Number(s.store_id), s]));

  let healed = 0, notFound = 0, errors = 0, examined = 0;

  for (const stub of stubs) {
    if (examined >= LIMIT) break;
    examined++;
    const setup = setupByStore.get(Number(stub.store_id));
    if (!setup) {
      console.log(`  ✗ ${stub.invoice_number} (${stub.inv_date}): no gmail setup for store ${stub.store_id}`);
      notFound++;
      continue;
    }

    // Search Gmail for this invoice number
    const q = `${senderQuery(setup)} "${stub.invoice_number}" has:attachment filename:pdf`;
    let ids = [];
    try {
      ids = await gmail.listMessageIds(setup.oauth_refresh_token, q);
    } catch (e) {
      console.log(`  ✗ ${stub.invoice_number}: gmail search failed: ${e.message}`);
      errors++;
      continue;
    }
    if (!ids.length) {
      console.log(`  – ${stub.invoice_number} (${stub.inv_date}): no matching email found`);
      notFound++;
      continue;
    }

    let done = false;
    for (const id of ids.slice(0, 3)) { // check up to 3 candidate messages
      try {
        const msg = await gmail.getMessageFull(setup.oauth_refresh_token, id);
        const atts = worker.collectPdfAttachments(msg.payload);
        for (const att of atts) {
          const file = await gmail.getAttachment(setup.oauth_refresh_token, id, att.attachmentId);
          if (!file.data?.length) continue;
          const parser = new InvoiceParser();
          const res = await parser.parseFromBuffer(file.data, att.filename || 'invoice.pdf');
          const match = (res?.invoices || []).find(
            (inv) => String(inv.invoiceNo) === String(stub.invoice_number)
          );
          if (!match) continue;

          if (DRY_RUN) {
            console.log(`  [dry-run] would heal ${stub.invoice_number}: ${match.items?.length || 0} items`);
            healed++;
            done = true;
            break;
          }
          await insertInvoiceRecord(match, stub.store_id, att.filename || 'invoice.pdf', stub.id);
          console.log(`  ✓ healed ${stub.invoice_number} (${stub.inv_date}): ${match.items?.length || 0} items inserted`);
          healed++;
          done = true;
          break;
        }
      } catch (e) {
        console.log(`  ✗ ${stub.invoice_number}: ${e.message}`);
        errors++;
      }
      if (done) break;
      await sleep(120);
    }
    if (!done && !DRY_RUN) {
      // distinguish "pdf found but invoice didn't parse/match" from "no email"
      console.log(`  – ${stub.invoice_number} (${stub.inv_date}): email found but no matching invoice parsed`);
      notFound++;
    }
    await sleep(120);
  }

  console.log(`\nDone. healed=${healed} notFound=${notFound} errors=${errors}${DRY_RUN ? ' (dry-run)' : ''}`);
  process.exit(0);
};

run().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
