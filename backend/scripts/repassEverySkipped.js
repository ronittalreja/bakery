// Re-delivers EVERY skipped/failed message from BOTH pipelines, for ALL
// stores, in one run — the "once and for all" sweep:
//
//   1. store_upload_log (ongoing sync) — RFC Message-IDs, located by header
//      search in All Mail.
//   2. store_setup_item_log (setup imports) — IMAP UIDs + the exact mailbox
//      folder the task counted (UIDs are folder-scoped).
//
// Every message goes through sync.processImapMessage → the real upload
// endpoints, which re-verify each doc: ROS stubs get replaced, healed docs
// upload, true duplicates skip again cheaply. Nothing is force-inserted.
//
// Prereq: node scripts/localUploadServer.js running (receives uploads :5000)
//
// Usage (from backend/):
//   node scripts/repassEverySkipped.js [store_id] [limit]
//   node scripts/repassEverySkipped.js          # everything
//   node scripts/repassEverySkipped.js 870830   # one store only
//   node scripts/repassEverySkipped.js 0 10     # smoke test, 10 messages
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

// ctx identical to repassSkipped.js — upload JWTs per store + PDF store-code routing
const buildCtx = async (setup, tokens, codeMap) => ({
  uploadJwt: await worker.uploadTokenFor(setup),
  codeMap,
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
});

const ICON = { uploaded: '✓', skipped: '•', failed: '✗' };
const mailDate = (msg) => {
  const d = msg?.date ? new Date(msg.date) : null;
  return d && !isNaN(d) ? d.toISOString().slice(0, 10) : '';
};

const processOne = async (setup, msg, source, ctx, stats) => {
  try {
    const r = await sync.processImapMessage(setup, msg, source, ctx);
    stats.up += r.uploaded; stats.dup += r.skipped; stats.fail += r.failed;
    const date = mailDate(msg);
    const label = DOC_LABEL[r.docType] || r.docType || '?';
    if (r.files?.length) {
      for (const f of r.files) {
        const det = f.detail ? ` — ${String(f.detail).slice(0, 90)}` : '';
        console.log(`   ${ICON[f.status] || '?'} ${f.status.toUpperCase().padEnd(8)} [${label}] ${f.filename}  (${date})${det}`);
      }
    } else {
      const tag = r.uploaded ? `OK ${r.uploaded} uploaded` : r.failed ? `FAIL ${r.failed}` : 'dup';
      console.log(`   ${tag} [${label}] ${(msg.subject || '').slice(0, 60)} (${date})`);
    }
  } catch (e) {
    stats.fail++;
    console.log(`   ✗ ERROR    [${DOC_LABEL[worker.classifySubject(msg.subject)] || '?'}] ${(msg.subject || source.messageId || '').slice(0, 60)} (${mailDate(msg)}) — ${e.message}`);
  }
  await sleep(120);
};

const main = async () => {
  const onlyStore = process.argv[2] && !process.argv[2].startsWith('--') && process.argv[2] !== '0' ? Number(process.argv[2]) : null;
  const limit = Number(process.argv[3]) || Infinity;
  const stats = { up: 0, dup: 0, fail: 0, miss: 0, orphan: 0 };
  const codeMap = await sync.loadStoreCodeMap();
  let budget = limit;

  // ---------- PHASE 1: setup-import path (IMAP UID + task mailbox) ----------
  console.log('=== Phase 1: setup item-log skips/fails (UID-based) ===');
  let q = `SELECT il.message_id AS uid, il.setup_id, t.mailbox, s.store_id,
                  s.gmail_address, s.gmail_app_password
           FROM store_setup_item_log il
           JOIN store_setup_tasks t ON t.id = il.task_id
           JOIN store_setups s ON s.id = t.setup_id
           WHERE il.status IN ('skipped','failed')`;
  const params = [];
  if (onlyStore) { q += ' AND s.store_id = ?'; params.push(onlyStore); }
  const [setupRows] = await db.execute(q, params);

  // orphans: item_log rows whose setup no longer exists
  const [orphanRows] = await db.execute(
    `SELECT COUNT(*) c FROM store_setup_item_log il
     LEFT JOIN store_setup_tasks t ON t.id = il.task_id
     LEFT JOIN store_setups s ON s.id = il.setup_id
     WHERE il.status IN ('skipped','failed') AND (t.id IS NULL OR s.id IS NULL)`
  );
  stats.orphan = orphanRows[0].c;

  // group by mailbox identity: (gmail_address, mailbox) -> {setup, store_id, uids}
  const groups = new Map();
  for (const r of setupRows) {
    if (!/^\d+$/.test(String(r.uid))) continue; // only IMAP UIDs are fetchable
    const box = r.mailbox || 'INBOX';
    const key = `${r.gmail_address}|${box}|${r.store_id}`;
    if (!groups.has(key)) groups.set(key, { gmail: r.gmail_address, pass: r.gmail_app_password, box, store_id: r.store_id, setup: r, uids: new Set() });
    groups.get(key).uids.add(Number(r.uid));
    groups.get(key).store_id = r.store_id; // same store per mailbox
  }
  const names = await storeNames([...groups.values()].map(g => g.store_id));
  console.log(`${setupRows.length} log row(s) -> ${[...groups.values()].reduce((n, g) => n + g.uids.size, 0)} distinct message(s) in ${groups.size} mailbox(es)`);
  for (const g of groups.values()) {
    console.log(`  ${names.get(g.store_id) || g.store_id} [${g.box}]: ${g.uids.size} msg(s)`);
  }

  for (const g of groups.values()) {
    if (budget <= 0) break;
    console.log(`\n→ ${names.get(g.store_id) || g.store_id} ${g.gmail} [${g.box}]`);
    let conn;
    try {
      conn = await imap.connect(g.gmail, g.pass);
      try { await imap.openMailbox(conn, g.box); }
      catch { await imap.openMailbox(conn, 'INBOX'); } // folder renamed/fallback
      const tokens = new Map();
      const ctx = await buildCtx({ ...g.setup, store_id: g.store_id }, tokens, codeMap);
      const reconnect = async () => {
        if (conn) await imap.end(conn).catch(() => {});
        conn = await imap.connect(g.gmail, g.pass);
        await imap.openMailbox(conn, g.box);
        console.log('   (reconnected)');
      };
      for (const uid of g.uids) {
        if (budget-- <= 0) break;
        try {
          let msg;
          try {
            msg = await imap.fetchMessage(conn, uid);
          } catch (e1) {
            if (!/closed|timed?\s?out|socket|econn/i.test(e1.message || '')) throw e1;
            await reconnect();
            msg = await imap.fetchMessage(conn, uid); // one retry on fresh socket
          }
          if (!msg) { stats.miss++; console.log(`   ? uid ${uid} — gone`); continue; }
          await processOne({ ...g.setup, store_id: g.store_id }, msg, { uid, messageId: msg.messageId || String(uid) }, ctx, stats);
        } catch (e) {
          stats.fail++;
          console.log(`   ERR uid ${uid} — ${e.message}`);
        }
      }
    } catch (e) {
      console.log(`   MAILBOX FAIL ${g.gmail} [${g.box}]: ${e.message}`);
      stats.fail += g.uids.size;
    } finally {
      if (conn) await imap.end(conn);
    }
  }

  // ---------- PHASE 2: sync path (RFC Message-ID in All Mail) ----------
  console.log('\n=== Phase 2: upload-log duplicates/fails (RFC id in All Mail) ===');
  let q2 = `SELECT DISTINCT source_store_id, message_id FROM store_upload_log
            WHERE status IN ('duplicate','failed') AND message_id LIKE '<%>'`;
  const p2 = [];
  if (onlyStore) { q2 += ' AND source_store_id = ?'; p2.push(onlyStore); }
  const [syncRows] = await db.execute(q2, p2);
  const byStore = new Map();
  for (const r of syncRows) {
    if (!byStore.has(r.source_store_id)) byStore.set(r.source_store_id, []);
    byStore.get(r.source_store_id).push(r.message_id);
  }
  const syncNames = await storeNames([...byStore.keys()]);
  console.log(`${syncRows.length} message(s) across ${byStore.size} mailbox(es)`);

  for (const [sourceStoreId, messageIds] of byStore) {
    if (budget <= 0) break;
    const [setups] = await db.execute(
      `SELECT * FROM store_setups WHERE store_id = ? AND COALESCE(run_kind,'import') = 'import'
         AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
       ORDER BY id DESC LIMIT 1`,
      [sourceStoreId]
    );
    const setup = setups[0];
    if (!setup) { console.log(`SKIP store_id=${sourceStoreId}: no sync-enabled setup`); continue; }

    let conn;
    try {
      conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
      await imap.openAllMail(conn);
      console.log(`\n→ ${syncNames.get(sourceStoreId) || sourceStoreId} (${setup.gmail_address}) — ${messageIds.length} message(s)`);
      const tokens = new Map();
      const ctx = await buildCtx(setup, tokens, codeMap);
      const reconnect2 = async () => {
        if (conn) await imap.end(conn).catch(() => {});
        conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
        await imap.openAllMail(conn);
        console.log('   (reconnected)');
      };
      for (const mid of messageIds) {
        if (budget-- <= 0) break;
        try {
          let uid, msg;
          try {
            uid = await imap.findUidByMessageId(conn, mid);
            if (uid) msg = await imap.fetchMessage(conn, uid);
          } catch (e1) {
            if (!/closed|timed?\s?out|socket|econn/i.test(e1.message || '')) throw e1;
            await reconnect2();
            uid = await imap.findUidByMessageId(conn, mid);
            if (uid) msg = await imap.fetchMessage(conn, uid);
          }
          if (!uid) { stats.miss++; console.log(`   ? ${mid.slice(0, 40)}… — not found`); continue; }
          await processOne(setup, msg, { uid, messageId: mid }, ctx, stats);
        } catch (e) {
          stats.fail++;
          console.log(`   ERR ${mid.slice(0, 40)}… — ${e.message}`);
        }
      }
    } catch (e) {
      console.log(`   MAILBOX FAIL ${setup.gmail_address}: ${e.message}`);
      stats.fail += messageIds.length;
    } finally {
      if (conn) await imap.end(conn);
    }
  }

  console.log(`\nDone. uploaded=${stats.up} duplicates=${stats.dup} failed=${stats.fail} not-found=${stats.miss} orphan-log-rows=${stats.orphan}`);
  process.exit(0);
};

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
