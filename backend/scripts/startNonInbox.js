// Start a non-inbox (archived/labeled mail) backfill LOCALLY — same thing the
// frontend "Non-Inbox" button does via POST /api/store-setup/noninbox, but
// runs the worker in this process so it works while Render is untouched.
// Counts All Mail minus INBOX per year, then auto-chains into upload through
// localUploadServer (:5000).
//
// Usage (from backend/, with localUploadServer running):
//   node scripts/startNonInbox.js <store_id> <year> [year...]
//   node scripts/startNonInbox.js 870830 2024 2025
//
// Shows up in the Store Setup → Import tab as a 'non-inbox' run with the
// same counts/progress/file-log UI. Ctrl+C only kills this watcher — the
// setup row stays 'counting'/'running' in the DB (resume via the UI or by
// re-running with the same args is blocked; use the UI Resume instead).
require('dotenv').config();
const db = require('../config/database');
const worker = require('../jobs/storeSetupWorker');

const storeId = Number(process.argv[2]);
const years = [...new Set(process.argv.slice(3).map(Number).filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100))].sort((a, b) => a - b);

const main = async () => {
  if (!Number.isFinite(storeId) || storeId <= 0 || !years.length) {
    console.error('Usage: node scripts/startNonInbox.js <store_id> <year> [year...]');
    process.exit(1);
  }

  // ensure run_kind column exists (migration 005 / lazy ensure may not have run here)
  const [cols] = await db.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'store_setups' AND COLUMN_NAME = 'run_kind'`
  );
  if (!cols.length) {
    await db.execute(`ALTER TABLE store_setups ADD COLUMN run_kind VARCHAR(20) NOT NULL DEFAULT 'import'`);
    console.log('added run_kind column');
  }

  const [src] = await db.execute(
    `SELECT id, gmail_address, gmail_app_password, sender_email, extra_senders FROM store_setups
     WHERE store_id = ? AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
     ORDER BY id DESC LIMIT 1`,
    [storeId]
  );
  if (!src.length) { console.error(`no Gmail setup found for store ${storeId}`); process.exit(1); }

  const [active] = await db.execute(
    `SELECT id, status FROM store_setups
     WHERE store_id = ? AND run_kind = 'noninbox' AND status IN ('counting','ready','running')`,
    [storeId]
  );
  if (active.length) {
    console.error(`non-inbox run already ${active[0].status} for store ${storeId} (setup #${active[0].id}) — use the UI to watch/resume it`);
    process.exit(1);
  }

  const [ins] = await db.execute(
    `INSERT INTO store_setups
     (store_id, gmail_address, gmail_app_password, sender_email, extra_senders, years, status, run_kind)
     VALUES (?, ?, ?, ?, ?, ?, 'ready', 'noninbox')`,
    [storeId, src[0].gmail_address, src[0].gmail_app_password ?? null,
     src[0].sender_email ?? null, src[0].extra_senders ?? null, JSON.stringify(years)]
  );
  const setupId = ins.insertId;
  console.log(`created non-inbox setup #${setupId} for store ${storeId}, years [${years.join(', ')}] — counting starts now`);
  console.log('Watch progress in Store Setup → Import tab (non-inbox badge). Keep this terminal open.');

  worker.startCounting(setupId);

  // keep the process alive — worker runs in background promises
  setInterval(() => {}, 60000);
};

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
