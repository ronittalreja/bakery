// Ongoing per-store email sync — the scalable replacement for the single-store
// email cron. For every store_setup with a stored Gmail OAuth refresh token,
// polls Gmail incrementally (historyId-first, date-scan fallback) and uploads
// new invoice/CRDR/ROS PDFs to that store's APIs.
//
// Triggered by POST /api/store-setup/sync-now (GitHub Action every 30 min,
// or manually). State per store lives in store_email_sync so each store
// progresses independently — one bad mailbox never blocks others.

const db = require('../config/database');
const gmail = require('../utils/gmailClient');
const worker = require('./storeSetupWorker');

const RECEIPT_SENDERS = [
  'receipt@mongini.in',
  'receipt1@mongini.in',
  'receipt2@mongini.in',
  'receipt3@mongini.in',
  'receipt4@mongini.in',
  'receipt5@mongini.in',
];

const MAX_MESSAGES_PER_RUN = 400;   // bound runtime per store per tick
const SEEN_IDS_CAP = 1500;
const SYNC_STALE_MS = 10 * 60 * 1000; // 'syncing' older than this = dead run (restart/crash)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tableEnsured = false;
const ensureSyncTable = async () => {
  if (tableEnsured) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS store_email_sync (
    store_id INT PRIMARY KEY,
    history_id VARCHAR(50) DEFAULT NULL,
    last_sync_at TIMESTAMP NULL DEFAULT NULL,
    seen_ids JSON DEFAULT NULL,
    status VARCHAR(20) DEFAULT 'idle',
    emails_processed INT DEFAULT 0,
    files_uploaded INT DEFAULT 0,
    last_error TEXT DEFAULT NULL,
    inv_uploaded INT DEFAULT 0,
    crdr_uploaded INT DEFAULT 0,
    ros_uploaded INT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.execute(`CREATE TABLE IF NOT EXISTS store_email_sync_daily (
    store_id INT NOT NULL,
    day CHAR(10) NOT NULL,
    emails INT DEFAULT 0,
    uploaded INT DEFAULT 0,
    inv INT DEFAULT 0,
    crdr INT DEFAULT 0,
    ros INT DEFAULT 0,
    PRIMARY KEY (store_id, day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  tableEnsured = true;
};

const istDay = (d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// One-time column adds for per-type upload counters (safe to re-run)
const ensureSyncColumns = async () => {
  for (const col of ['inv_uploaded', 'crdr_uploaded', 'ros_uploaded']) {
    try {
      await db.execute(`ALTER TABLE store_email_sync ADD COLUMN ${col} INT DEFAULT 0`);
    } catch { /* column already exists */ }
  }
};

const senderQuery = (setup) => {
  if (setup.sender_email) return `from:${setup.sender_email}`;
  return `{${RECEIPT_SENDERS.map((s) => `from:${s}`).join(' ')}}`;
};

const getState = async (storeId) => {
  const [rows] = await db.execute('SELECT * FROM store_email_sync WHERE store_id = ?', [storeId]);
  return rows[0] || null;
};

const saveState = async (storeId, fields) => {
  const keys = Object.keys(fields);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  await db.execute(
    `INSERT INTO store_email_sync (store_id, ${keys.join(', ')})
     VALUES (?, ${keys.map(() => '?').join(', ')})
     ON DUPLICATE KEY UPDATE ${sets}`,
    [storeId, ...keys.map((k) => fields[k]), ...keys.map((k) => fields[k])]
  );
};

// Returns array of {id, historyId?} new message candidates for this store.
const fetchNewMessageIds = async (setup, state) => {
  const token = setup.oauth_refresh_token;
  const sender = senderQuery(setup);

  // Primary: incremental via Gmail history API
  if (state?.history_id) {
    try {
      const { google } = require('googleapis');
      const { clientForRefreshToken } = require('../utils/gmailOAuth');
      const gmailApi = google.gmail({ version: 'v1', auth: clientForRefreshToken(token) });
      const res = await gmailApi.users.history.list({
        userId: 'me',
        startHistoryId: state.history_id,
        historyTypes: ['messageAdded'],
        maxResults: 500,
      });
      const ids = [];
      for (const h of res.data.history || []) {
        for (const m of h.messagesAdded || []) ids.push(m.message.id);
      }
      return { ids, viaHistory: true };
    } catch (err) {
      // historyId expired (>~1 week idle) or other failure — fall through to scan
      console.warn(`[sync] store ${setup.store_id} history.list failed (${err.message}), falling back to date scan`);
    }
  }

  // Fallback / first run: date-window scan of PDF mails from the store's senders.
  // First run only looks back 2 days — older mail is the bulk importer's job.
  const since = state?.last_sync_at
    ? new Date(state.last_sync_at)
    : new Date(Date.now() - 2 * 24 * 3600 * 1000);
  const y = since.getUTCFullYear();
  const m = String(since.getUTCMonth() + 1).padStart(2, '0');
  const d = String(since.getUTCDate()).padStart(2, '0');
  const q = `${sender} has:attachment filename:pdf after:${y}/${m}/${d}`;
  const ids = await gmail.listMessageIds(token, q);
  return { ids, viaHistory: false };
};

const processMessage = async (setup, messageId, uploadJwt) => {
  const msg = await gmail.getMessageFull(setup.oauth_refresh_token, messageId);
  const subject = (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === 'subject')?.value || '';
  const docType = worker.classifySubject(subject);
  if (!docType) return { uploaded: 0, skipped: 1 };

  const atts = worker.collectPdfAttachments(msg.payload);
  if (!atts.length) return { uploaded: 0, skipped: 1 };

  let uploaded = 0, skipped = 0, failed = 0;
  for (const att of atts) {
    try {
      const file = await gmail.getAttachment(setup.oauth_refresh_token, messageId, att.attachmentId);
      if (!file.data?.length) { skipped++; continue; }
      const up = await worker.uploadPdf({
        buffer: file.data,
        filename: att.filename || `${messageId}.pdf`,
        docType,
        storeId: setup.store_id,
        token: uploadJwt,
      });
      if (up?.__skipped) skipped++; else uploaded++;
    } catch (err) {
      failed++;
      console.warn(`[sync] store ${setup.store_id} upload fail ${att.filename}: ${err.message}`);
    }
  }
  return { uploaded, skipped, failed, docType, historyId: msg.historyId };
};

const syncStore = async (setup) => {
  await ensureSyncTable();
  await ensureSyncColumns();
  const storeId = setup.store_id;
  const state = await getState(storeId);

  // Skip if a sync is genuinely in progress; a stale 'syncing' means the
  // process died mid-run (deploy/restart) — safe to take over.
  if (state?.status === 'syncing' && state.updated_at &&
      Date.now() - new Date(state.updated_at).getTime() < SYNC_STALE_MS) {
    return { storeId, skipped: 'already syncing' };
  }

  const seen = new Set(Array.isArray(state?.seen_ids) ? state.seen_ids : (typeof state?.seen_ids === 'string' ? JSON.parse(state.seen_ids || '[]') : []));

  await saveState(storeId, { status: 'syncing', last_error: null });

  const { ids } = await fetchNewMessageIds(setup, state);
  const fresh = ids.filter((id) => !seen.has(id)).slice(0, MAX_MESSAGES_PER_RUN);

  let uploaded = 0, skipped = 0, failed = 0, processed = 0;
  let invUp = 0, crdrUp = 0, rosUp = 0;
  let latestHistoryId = state?.history_id || null;
  const uploadJwt = await worker.uploadTokenFor(setup);

  for (const id of fresh) {
    try {
      const r = await processMessage(setup, id, uploadJwt);
      uploaded += r.uploaded; skipped += r.skipped; failed += r.failed; processed++;
      if (r.uploaded > 0 && r.docType === 'invoice') invUp += r.uploaded;
      else if (r.uploaded > 0 && r.docType === 'crdr') crdrUp += r.uploaded;
      else if (r.uploaded > 0 && r.docType === 'ros') rosUp += r.uploaded;
      if (r.historyId) latestHistoryId = r.historyId;
      seen.add(id);
    } catch (err) {
      failed++;
      console.warn(`[sync] store ${storeId} msg ${id} failed: ${err.message}`);
      if (err?.code === 401 || err?.response?.status === 401) {
        await saveState(storeId, { status: 'auth_error', last_error: 'Gmail authorization expired — reconnect via Store Setup' });
        return { storeId, error: 'auth' };
      }
    }
    await sleep(100);
  }

  // Trim seen_ids to cap (keep most recent)
  const seenArr = [...seen].slice(-SEEN_IDS_CAP);
  await saveState(storeId, {
    status: 'idle',
    history_id: latestHistoryId,
    last_sync_at: new Date(),
    seen_ids: JSON.stringify(seenArr),
    emails_processed: (state?.emails_processed || 0) + processed,
    files_uploaded: (state?.files_uploaded || 0) + uploaded,
    inv_uploaded: (state?.inv_uploaded || 0) + invUp,
    crdr_uploaded: (state?.crdr_uploaded || 0) + crdrUp,
    ros_uploaded: (state?.ros_uploaded || 0) + rosUp,
    last_error: failed ? `${failed} failures this run` : null,
  });

  // Daily rollup (IST) — powers the "today / yesterday" stats on the sync tab
  if (processed || uploaded) {
    await db.execute(
      `INSERT INTO store_email_sync_daily (store_id, day, emails, uploaded, inv, crdr, ros)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         emails = emails + VALUES(emails), uploaded = uploaded + VALUES(uploaded),
         inv = inv + VALUES(inv), crdr = crdr + VALUES(crdr), ros = ros + VALUES(ros)`,
      [storeId, istDay(), processed, uploaded, invUp, crdrUp, rosUp]
    ).catch((e) => console.warn(`[sync] daily rollup failed store ${storeId}:`, e.message));
  }

  return { storeId, processed, uploaded, skipped, failed };
};

// Sync every store that has a Gmail OAuth token. Sequential — gentle on quota.
const syncAllStores = async () => {
  await ensureSyncTable();
  const [setups] = await db.execute(
    `SELECT s.* FROM store_setups s
     WHERE s.oauth_refresh_token IS NOT NULL
       AND s.status NOT IN ('draft','pending_oauth')
     ORDER BY s.id`
  );
  const results = [];
  for (const setup of setups) {
    try {
      const r = await syncStore(setup);
      results.push(r);
      console.log(`[sync] store ${setup.store_id} (${setup.gmail_address}):`, JSON.stringify(r));
    } catch (err) {
      console.error(`[sync] store ${setup.store_id} failed:`, err.message);
      await saveState(setup.store_id, { status: 'error', last_error: err.message }).catch(() => {});
      results.push({ storeId: setup.store_id, error: err.message });
    }
    await sleep(2000); // space out stores — shared Gmail quota is per-account anyway
  }
  return results;
};

module.exports = { syncAllStores, syncStore, ensureSyncTable };
