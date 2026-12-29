// Re-pass every file the sync skipped or failed — no date window needed.
// Pulls the distinct RFC Message-IDs from store_upload_log (status
// 'duplicate'/'failed'), finds each message in the store's All Mail, and
// re-runs the exact sync upload path. Upload endpoints still dedupe true
// duplicates; ROS stubs get replaced by the real docs.
//
// Usage (from backend/):
//   node scripts/localUploadServer.js          # terminal 1 — receives uploads on :5000
//   node scripts/repassSkipped.js [store_id] [limit]
//
// Examples:
//   node scripts/repassSkipped.js          # every store, all skipped messages
//   node scripts/repassSkipped.js 1        # store_id 1 (R3309) only
//   node scripts/repassSkipped.js 1 5      # first 5 messages (smoke test)
require('dotenv').config();
const db = require('../config/database');
const imap = require('../utils/imapClient');
const worker = require('../jobs/storeSetupWorker');
const sync = require('../jobs/storeEmailSync');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

const DOC_LABEL = { invoice: 'INV', crdr: 'CRDR', ros: 'ROS' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const main = async () => {
  const onlyStore = process.argv[2] && !process.argv[2].startsWith('--') ? Number(process.argv[2]) : null;
  const limit = Number(process.argv[3]) || Infinity;

  // Distinct messages that produced a skipped/failed upload, grouped by the
  // mailbox owner (source_store_id). RFC Message-IDs only — legacy hex ids
  // can't be located by header search.
  let q = `SELECT DISTINCT source_store_id, message_id FROM store_upload_log
           WHERE status IN ('duplicate','failed') AND message_id LIKE '<%>'`;
  const params = [];
  if (onlyStore) { q += ' AND source_store_id = ?'; params.push(onlyStore); }
  const [rows] = await db.execute(q, params);

  const byStore = new Map();
  for (const r of rows) {
    if (!byStore.has(r.source_store_id)) byStore.set(r.source_store_id, []);
    byStore.get(r.source_store_id).push(r.message_id);
  }
  const names = await storeNames([...byStore.keys()]);
  console.log(`Re-pass: ${rows.length} skipped/failed message(s) across ${byStore.size} store mailbox(es)`);
  for (const [sid, ids] of byStore) {
    console.log(`  ${names.get(sid) || `store_id=${sid}`}: ${ids.length} message(s)`);
  }

  let totalUp = 0, totalDup = 0, totalFail = 0, totalMiss = 0;

  for (const [sourceStoreId, messageIds] of byStore) {
    const [setups] = await db.execute(
      `SELECT * FROM store_setups WHERE store_id = ? AND COALESCE(run_kind,'import') = 'import'
         AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
       ORDER BY id DESC LIMIT 1`,
      [sourceStoreId]
    );
    const setup = setups[0];
    if (!setup) { console.log(`\nSKIP store_id=${sourceStoreId}: no sync-enabled setup`); continue; }

    const conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
    await imap.openAllMail(conn);
    console.log(`\n→ ${names.get(sourceStoreId) || sourceStoreId} (${setup.gmail_address}) — ${messageIds.length} message(s)`);

    const uploadJwt = await worker.uploadTokenFor(setup);
    const tokens = new Map([[sourceStoreId, uploadJwt]]);
    const ctx = {
      uploadJwt,
      codeMap: await sync.loadStoreCodeMap(),
      tokenFor: async (sid) => {
        if (!tokens.has(sid)) {
          const [users] = await db.execute(
            `SELECT id, username, role FROM users WHERE store_id = ? AND role = 'store_manager' LIMIT 1`,
            [sid]
          );
          const u = users[0];
          if (!u) throw new Error(`no store_manager user for store ${sid}`);
          tokens.set(sid, jwt.sign({ id: u.id, username: u.username, role: 'store_manager', store_id: sid }, getJwtSecret(), { expiresIn: '6h' }));
        }
        return tokens.get(sid);
      },
    };

    let n = 0;
    for (const mid of messageIds) {
      if (n >= limit) break;
      n++;
      try {
        const uid = await imap.findUidByMessageId(conn, mid);
        if (!uid) { totalMiss++; console.log(`   ? ${mid.slice(0, 40)}… — not found in All Mail`); continue; }
        const msg = await imap.fetchMessage(conn, uid);
        const r = await sync.processImapMessage(setup, msg, { uid, messageId: mid }, ctx);
        totalUp += r.uploaded; totalDup += r.skipped; totalFail += r.failed;
        const tag = r.uploaded ? `✓ ${r.uploaded} uploaded` : r.failed ? `✗ ${r.failed} failed` : '• all duplicates';
        console.log(`   ${tag} [${DOC_LABEL[r.docType] || r.docType || '?'}] ${msg.subject?.slice(0, 60) || mid.slice(0, 40)}`);
      } catch (e) {
        totalFail++;
        console.log(`   ✗ ${mid.slice(0, 40)}… — ${e.message}`);
      }
      await sleep(150);
    }
    await imap.end(conn);
  }

  console.log(`\nDone. uploaded=${totalUp} duplicates=${totalDup} failed=${totalFail} not-found=${totalMiss}`);
  process.exit(0);
};

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
