// Manual lookback sync — re-scans a store's Gmail (All Mail, so labeled/
// archived mail is included) for the last N days and uploads any PDFs the
// regular sync hasn't seen.
//
// Usage (from backend/):
//   node scripts/localUploadServer.js          # terminal 1 — receives uploads on :5000
//   node scripts/syncLookback.js <store_id|all|R3309> <days> [noninbox] [force]
//
// Examples:
//   node scripts/syncLookback.js 1 30     # store_id 1, last 30 days
//   node scripts/syncLookback.js R3309 30 # by store code
//   node scripts/syncLookback.js all 7    # every sync-enabled store
//   node scripts/syncLookback.js R3309 365 noninbox
//     # ONLY archived/labeled/other-folder mail — skips anything in INBOX
//   node scripts/syncLookback.js R3309 30 force
//     # re-pass already-synced mail (seen_ids ignored; doc dedupe still applies)
//
// Prints each store's result plus every file uploaded — including the
// TARGET store (store-code routing inside PDFs can send a file to a
// different store than the mailbox owner).
require('dotenv').config();
const db = require('../config/database');
const sync = require('../jobs/storeEmailSync');

const DOC_LABEL = { invoice: 'INV', crdr: 'CRDR', ros: 'ROS' };

const storeNames = async (ids) => {
  const map = new Map();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return map;
  const [rows] = await db.execute(
    `SELECT id, store_code, store_name FROM stores WHERE id IN (${uniq.map(() => '?').join(',')})`,
    uniq
  );
  for (const r of rows) map.set(r.id, `${r.store_name || r.store_code} (${r.store_code})`);
  return map;
};

// Upload-log rows written during this run — id watermark avoids timestamp
// comparisons entirely (uploaded_at is DB-clock, node is local-TZ).
const newLogRows = async (afterId) => {
  const [rows] = await db.execute(
    `SELECT l.id, l.store_id, l.source_store_id, l.doc_type, l.filename, l.status, l.detail
     FROM store_upload_log l WHERE l.id > ? ORDER BY l.id`,
    [afterId]
  );
  return rows;
};

const maxLogId = async () => {
  const [rows] = await db.execute('SELECT COALESCE(MAX(id), 0) AS m FROM store_upload_log');
  return Number(rows[0].m);
};

const resolveSetups = async (arg) => {
  if (String(arg).toLowerCase() === 'all') {
    const [rows] = await db.execute(
      `SELECT s.*, st.store_code, st.store_name FROM store_setups s
       LEFT JOIN stores st ON st.id = s.store_id
       WHERE s.gmail_app_password IS NOT NULL AND s.gmail_app_password != ''
         AND s.status NOT IN ('draft','pending_oauth')
       ORDER BY s.store_id`
    );
    return rows;
  }
  // numeric → store_id; otherwise treat as store_code (e.g. R3309)
  const num = Number(arg);
  let rows;
  if (Number.isFinite(num) && /^\d+$/.test(String(arg).trim())) {
    [rows] = await db.execute(
      `SELECT s.*, st.store_code, st.store_name FROM store_setups s
       LEFT JOIN stores st ON st.id = s.store_id
       WHERE s.store_id = ? AND s.gmail_app_password IS NOT NULL AND s.gmail_app_password != ''
         AND s.status NOT IN ('draft','pending_oauth')
       ORDER BY s.id DESC LIMIT 1`,
      [num]
    );
  } else {
    [rows] = await db.execute(
      `SELECT s.*, st.store_code, st.store_name FROM store_setups s
       JOIN stores st ON st.id = s.store_id
       WHERE UPPER(st.store_code) = UPPER(?)
         AND s.gmail_app_password IS NOT NULL AND s.gmail_app_password != ''
         AND s.status NOT IN ('draft','pending_oauth')
       ORDER BY s.id DESC LIMIT 1`,
      [String(arg).trim()]
    );
  }
  return rows;
};

const main = async () => {
  const arg = process.argv[2];
  const days = Number(process.argv[3]);
  const flags = [process.argv[4], process.argv[5]].map((a) => String(a || '').toLowerCase());
  const nonInboxOnly = flags.some((f) => ['noninbox', 'non-inbox', 'archived', 'labels'].includes(f));
  // force — reprocess messages already in seen_ids (doc-level dedupe at the
  // upload endpoints still skips true duplicates; use after fixes that make
  // previously-skipped files importable, e.g. ROS-stub replacement).
  const force = flags.includes('force');
  if (!arg || !Number.isFinite(days) || days <= 0) {
    console.log('Usage: node scripts/syncLookback.js <store_id|all|STORE_CODE> <days> [noninbox] [force]');
    console.log('  e.g. node scripts/syncLookback.js R3309 30');
    console.log('       node scripts/syncLookback.js R3309 365 noninbox  # archived/labeled mail only');
    console.log('       node scripts/syncLookback.js R3309 30 force     # re-pass already-synced mail');
    process.exit(1);
  }

  const setups = await resolveSetups(arg);
  if (!setups.length) {
    console.log(`No sync-enabled setup found for "${arg}"`);
    process.exit(1);
  }

  console.log(`Syncing ${setups.length} store(s), lookback ${days} days (All Mail${nonInboxOnly ? ', non-INBOX only' : ''}${force ? ', FORCE re-pass' : ''})...\n`);

  for (const setup of setups) {
    const label = `${setup.store_name || setup.store_code || ''} (${setup.store_code || setup.store_id}) [store_id=${setup.store_id}, setup=${setup.id}]`;
    const watermark = await maxLogId();
    process.stdout.write(`→ ${label} ... `);

    let result;
    try {
      result = await sync.syncStore(setup, { sinceDays: days, nonInboxOnly, ignoreSeen: force });
    } catch (e) {
      result = { error: e.message };
    }

    if (result?.error === 'auth') {
      console.log('AUTH FAILED — check app password in Store Setup');
      continue;
    }
    if (result?.skipped) {
      console.log(`skipped (${result.skipped})`);
      continue;
    }
    if (result?.error) {
      console.log(`ERROR: ${result.error}`);
      continue;
    }

    console.log(
      `processed=${result.processed} uploaded=${result.uploaded} ` +
      `skipped=${result.skipped} failed=${result.failed} via=${result.via}`
    );

    const rows = await newLogRows(watermark);
    if (!rows.length) {
      console.log('   (no file outcomes logged)');
      continue;
    }
    const names = await storeNames(rows.flatMap((r) => [r.store_id, r.source_store_id]));
    for (const r of rows) {
      const target = names.get(r.store_id) || `store_id=${r.store_id}`;
      const src = r.source_store_id && r.source_store_id !== r.store_id
        ? ` <- from ${names.get(r.source_store_id) || `store_id=${r.source_store_id}`}`
        : '';
      const mark = r.status === 'uploaded' ? '✓' : r.status === 'failed' ? '✗' : '•';
      console.log(
        `   ${mark} [${DOC_LABEL[r.doc_type] || r.doc_type}] ${r.filename || '(no name)'}\n` +
        `       → ${target}${src}${r.status !== 'uploaded' ? ` (${r.status}${r.detail ? `: ${String(r.detail).slice(0, 120)}` : ''})` : ''}`
      );
    }
  }

  console.log('\nDone.');
  process.exit(0);
};

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
