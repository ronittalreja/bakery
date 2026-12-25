const logger = require('../utils/logger').createLogger('storeEmailSync');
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
const imap = require('../utils/imapClient');
const worker = require('./storeSetupWorker');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

// Mailbox auth: OAuth refresh token (Gmail API) when present, else IMAP with
// the store's Gmail app password.
const useImap = (setup) => !setup.oauth_refresh_token && !!setup.gmail_app_password;

const RECEIPT_SENDERS = [
  'receipt@mongini.in',
  'receipt1@mongini.in',
  'receipt2@mongini.in',
  'receipt3@mongini.in',
  'receipt4@mongini.in',
  'receipt5@mongini.in',
  'receipt6@mongini.in',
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

const senderList = (setup) => {
  // Every store watches ALL receipt*@mongini.in senders plus any custom
  // addresses added via extra_senders (and legacy sender_email if set).
  const senders = new Set(RECEIPT_SENDERS);
  if (setup.sender_email) senders.add(String(setup.sender_email).toLowerCase());
  let extra = [];
  try { extra = JSON.parse(setup.extra_senders || '[]'); } catch { extra = []; }
  for (const e of Array.isArray(extra) ? extra : []) {
    const v = String(e || '').trim().toLowerCase();
    if (v) senders.add(v);
  }
  return [...senders];
};

const senderQuery = (setup) => `{${senderList(setup).map((s) => `from:${s}`).join(' ')}}`;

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

// Per-file upload log — powers the live "Uploads today" feed in Store Setup
// and the daily digest email. store_id = the store the file was uploaded FOR
// (may differ from source_store_id when PDF store-code routing reroutes it).
let uploadLogEnsured = false;
const ensureUploadLogTable = async () => {
  if (uploadLogEnsured) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS store_upload_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL,
    source_store_id INT DEFAULT NULL,
    doc_type VARCHAR(10) NOT NULL,
    filename VARCHAR(500) DEFAULT NULL,
    message_id VARCHAR(255) DEFAULT NULL,
    status VARCHAR(20) NOT NULL,
    detail VARCHAR(500) DEFAULT NULL,
    day CHAR(10) NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_day (day),
    INDEX idx_uploaded_at (uploaded_at),
    INDEX idx_store (store_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  uploadLogEnsured = true;
};

const logUpload = async ({ sourceStoreId, storeId, docType, filename, messageId, status, detail }) => {
  try {
    await ensureUploadLogTable();
    await db.execute(
      `INSERT INTO store_upload_log (store_id, source_store_id, doc_type, filename, message_id, status, detail, day)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [storeId, sourceStoreId ?? null, docType, filename ? String(filename).slice(0, 490) : null,
       messageId ? String(messageId).slice(0, 250) : null, status,
       detail ? String(detail).slice(0, 490) : null, istDay()]
    );
  } catch (e) {
    logger.warn(`[sync] upload log write failed: ${e.message}`);
  }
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
      logger.warn(`[sync] store ${setup.store_id} history.list failed (${err.message}), falling back to date scan`);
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

// ---- Store-code (Rxxxx) routing -------------------------------------------
// Franchise docs carry the receiver's shop code (e.g. "... ENTERPRISE ( SHAHAD ) - R3309").
// If a PDF resolves to exactly one known store code, the file is uploaded to
// THAT store; otherwise it falls back to the store that owns the mailbox.

const CODE_MAP_TTL = 10 * 60 * 1000;
let codeMapCache = { at: 0, map: null };

const loadStoreCodeMap = async () => {
  if (codeMapCache.map && Date.now() - codeMapCache.at < CODE_MAP_TTL) return codeMapCache.map;
  const [rows] = await db.execute('SELECT id, store_code FROM stores');
  const map = new Map();
  for (const r of rows) map.set(String(r.store_code).toUpperCase(), r.id);
  codeMapCache = { at: Date.now(), map };
  return map;
};

const extractPdfStoreCodes = async (buffer, maxPages = 5) => {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
    const anyCodes = new Set();
    const receiverCodes = new Set();
    const pages = Math.min(doc.numPages, maxPages);
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = new Map();
      for (const item of tc.items) {
        if (!item.str || !item.str.trim()) continue;
        const y = Math.round(item.transform[5] * 2) / 2;
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push({ x: item.transform[4], str: item.str });
      }
      for (const items of rows.values()) {
        const line = items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ');
        const m = line.match(/\bR\d{3,6}\b/i);
        if (!m) continue;
        const code = m[0].toUpperCase();
        anyCodes.add(code);
        if (/ENTERPRISE/i.test(line)) receiverCodes.add(code);
      }
    }
    return receiverCodes.size ? [...receiverCodes] : [...anyCodes];
  } catch {
    return [];
  }
};

const processMessage = async (setup, messageId, ctx) => {
  const msg = await gmail.getMessageFull(setup.oauth_refresh_token, messageId);
  if (!msg?.payload) return { uploaded: 0, skipped: 1 };
  const subject = (msg.payload?.headers || []).find((h) => h?.name?.toLowerCase() === 'subject')?.value || '';
  const docType = worker.classifySubject(subject);
  if (!docType) return { uploaded: 0, skipped: 1 };

  const atts = worker.collectPdfAttachments(msg.payload);
  if (!atts.length) return { uploaded: 0, skipped: 1 };

  let uploaded = 0, skipped = 0, failed = 0;
  for (const att of atts) {
    try {
      const file = await gmail.getAttachment(setup.oauth_refresh_token, messageId, att.attachmentId);
      if (!file?.data?.length) { skipped++; continue; }

      // Route by receiver store code (Rxxxx) when unambiguous; else own store
      let targetStoreId = setup.store_id;
      let targetToken = ctx.uploadJwt;
      try {
        const codes = await extractPdfStoreCodes(file.data);
        if (codes.length === 1) {
          const mapped = ctx.codeMap?.get(codes[0]);
          if (mapped && mapped !== setup.store_id) {
            targetStoreId = mapped;
            targetToken = await ctx.tokenFor(targetStoreId);
          }
        }
      } catch { /* routing is best-effort — fall back to own store */ }

      const up = await worker.uploadPdf({
        buffer: file.data,
        filename: att.filename || `${messageId}.pdf`,
        docType,
        storeId: targetStoreId,
        token: targetToken,
      });
      if (up?.__skipped) {
        skipped++;
        await logUpload({ sourceStoreId: setup.store_id, storeId: targetStoreId, docType, filename: att.filename, messageId, status: 'duplicate', detail: up.detail });
      } else {
        uploaded++;
        await logUpload({ sourceStoreId: setup.store_id, storeId: targetStoreId, docType, filename: att.filename, messageId, status: 'uploaded' });
      }
    } catch (err) {
      failed++;
      logger.warn(`[sync] store ${setup.store_id} upload fail ${att?.filename}: ${err.message}`);
      await logUpload({ sourceStoreId: setup.store_id, storeId: setup.store_id, docType, filename: att?.filename, messageId, status: 'failed', detail: err.message });
    }
  }
  return { uploaded, skipped, failed, docType, historyId: msg.historyId };
};

// IMAP variant of processMessage — the message is already parsed, attachments
// are Buffers, and dedupe keys on the RFC Message-ID (stable across sessions).
const processImapMessage = async (setup, msg, source, ctx) => {
  const docType = worker.classifySubject(msg.subject);
  if (!docType || !msg.attachments.length) return { uploaded: 0, skipped: 1 };
  const refName = source?.messageId || source?.uid || 'message';

  let uploaded = 0, skipped = 0, failed = 0;
  for (const att of msg.attachments || []) {
    if (!att?.data?.length) { skipped++; continue; }
    try {
      let targetStoreId = setup.store_id;
      let targetToken = ctx.uploadJwt;
      try {
        const codes = await extractPdfStoreCodes(att.data);
        if (codes.length === 1) {
          const mapped = ctx.codeMap?.get(codes[0]);
          if (mapped && mapped !== setup.store_id) {
            targetStoreId = mapped;
            targetToken = await ctx.tokenFor(targetStoreId);
          }
        }
      } catch { /* routing is best-effort — fall back to own store */ }

      const up = await worker.uploadPdf({
        buffer: att.data,
        filename: att.filename || `${refName}.pdf`,
        docType,
        storeId: targetStoreId,
        token: targetToken,
        sourceRef: { uid: source?.uid, messageId: source?.messageId, filename: att.filename },
      });
      const imapMsgId = source?.messageId || String(source?.uid || '');
      if (up?.__skipped) {
        skipped++;
        await logUpload({ sourceStoreId: setup.store_id, storeId: targetStoreId, docType, filename: att.filename, messageId: imapMsgId, status: 'duplicate', detail: up.detail });
      } else {
        uploaded++;
        await logUpload({ sourceStoreId: setup.store_id, storeId: targetStoreId, docType, filename: att.filename, messageId: imapMsgId, status: 'uploaded' });
      }
    } catch (err) {
      failed++;
      logger.warn(`[sync] store ${setup.store_id} upload fail ${att?.filename}: ${err.message}`);
      await logUpload({ sourceStoreId: setup.store_id, storeId: setup.store_id, docType, filename: att?.filename, messageId: source?.messageId || String(source?.uid || ''), status: 'failed', detail: err.message });
    }
  }
  return { uploaded, skipped, failed, docType };
};

// Ongoing sync for app-password (IMAP) setups. No Gmail history API exists on
// IMAP, so each run searches FROM the watched senders SINCE last_sync_at
// (2-day lookback on first run) and dedupes on RFC Message-ID.
const syncStoreImap = async (setup, state) => {
  const storeId = setup.store_id;
  const seen = new Set(Array.isArray(state?.seen_ids) ? state.seen_ids : (typeof state?.seen_ids === 'string' ? JSON.parse(state.seen_ids || '[]') : []));

  await saveState(storeId, { status: 'syncing', last_error: null });

  const sinceDate = state?.last_sync_at ? new Date(state.last_sync_at) : new Date(Date.now() - 2 * 24 * 3600 * 1000);
  const sy = sinceDate.getUTCFullYear();
  const sm = String(sinceDate.getUTCMonth() + 1).padStart(2, '0');
  const sd = String(sinceDate.getUTCDate()).padStart(2, '0');

  let conn = null;
  try {
    conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
    await imap.openInbox(conn);

    const uids = await imap.searchUids(conn, imap.buildCriteria({
      senders: senderList(setup),
      since: { y: sy, m: parseInt(sm, 10), d: parseInt(sd, 10) },
    }));
    const metas = await imap.fetchMeta(conn, uids);
    const fresh = metas
      .filter((m) => m.hasPdf && m.messageId && !seen.has(m.messageId))
      .slice(0, MAX_MESSAGES_PER_RUN);

    let uploaded = 0, skipped = 0, failed = 0, processed = 0;
    let invUp = 0, crdrUp = 0, rosUp = 0;

    const uploadJwt = await worker.uploadTokenFor(setup);
    const tokens = new Map([[storeId, uploadJwt]]);
    const ctx = {
      uploadJwt,
      codeMap: await loadStoreCodeMap(),
      tokenFor: async (sid) => {
        if (!tokens.has(sid)) {
          const [users] = await db.execute(
            `SELECT id, username, role FROM users WHERE store_id = ? AND role = 'store_manager' LIMIT 1`,
            [sid]
          );
          const u = users[0];
          if (!u) throw new Error(`no store_manager user for store ${sid}`);
          tokens.set(sid, jwt.sign(
            { id: u.id, username: u.username, role: 'store_manager', store_id: sid },
            getJwtSecret(),
            { expiresIn: '6h' }
          ));
        }
        return tokens.get(sid);
      },
    };

    for (const meta of fresh) {
      try {
        const msg = await imap.fetchMessage(conn, meta.uid);
        const r = await processImapMessage(setup, msg, { uid: meta.uid, messageId: meta.messageId }, ctx);
        uploaded += r.uploaded; skipped += r.skipped; failed += r.failed; processed++;
        if (r.uploaded > 0 && r.docType === 'invoice') invUp += r.uploaded;
        else if (r.uploaded > 0 && r.docType === 'crdr') crdrUp += r.uploaded;
        else if (r.uploaded > 0 && r.docType === 'ros') rosUp += r.uploaded;
        seen.add(meta.messageId);
      } catch (err) {
        failed++;
        logger.warn(`[sync] store ${storeId} IMAP msg uid ${meta.uid} failed: ${err.message}`);
      }
      await sleep(100);
    }

    const seenArr = [...seen].slice(-SEEN_IDS_CAP);
    await saveState(storeId, {
      status: 'idle',
      last_sync_at: new Date(),
      seen_ids: JSON.stringify(seenArr),
      emails_processed: (state?.emails_processed || 0) + processed,
      files_uploaded: (state?.files_uploaded || 0) + uploaded,
      inv_uploaded: (state?.inv_uploaded || 0) + invUp,
      crdr_uploaded: (state?.crdr_uploaded || 0) + crdrUp,
      ros_uploaded: (state?.ros_uploaded || 0) + rosUp,
      last_error: failed ? `${failed} failures this run` : null,
    });

    if (processed || uploaded) {
      await db.execute(
        `INSERT INTO store_email_sync_daily (store_id, day, emails, uploaded, inv, crdr, ros)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           emails = emails + VALUES(emails), uploaded = uploaded + VALUES(uploaded),
           inv = inv + VALUES(inv), crdr = crdr + VALUES(crdr), ros = ros + VALUES(ros)`,
        [storeId, istDay(), processed, uploaded, invUp, crdrUp, rosUp]
      ).catch((e) => logger.warn(`[sync] daily rollup failed store ${storeId}:`, e.message));
    }

    return { storeId, processed, uploaded, skipped, failed, via: 'imap' };
  } catch (err) {
    const authFail = /auth|login|credentials|ENOENT|ETIMEDOUT|ECONNREFUSED/i.test(err.message || '');
    await saveState(storeId, {
      status: authFail ? 'auth_error' : 'error',
      last_error: authFail
        ? 'Gmail app password rejected — update it in Store Setup'
        : err.message,
    }).catch(() => {});
    if (authFail) return { storeId, error: 'auth' };
    throw err;
  } finally {
    if (conn) await imap.end(conn).catch(() => {});
  }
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

  if (useImap(setup)) return syncStoreImap(setup, state);

  const seen = new Set(Array.isArray(state?.seen_ids) ? state.seen_ids : (typeof state?.seen_ids === 'string' ? JSON.parse(state.seen_ids || '[]') : []));

  await saveState(storeId, { status: 'syncing', last_error: null });

  const { ids } = await fetchNewMessageIds(setup, state);
  const fresh = ids.filter((id) => !seen.has(id)).slice(0, MAX_MESSAGES_PER_RUN);

  let uploaded = 0, skipped = 0, failed = 0, processed = 0;
  let invUp = 0, crdrUp = 0, rosUp = 0;
  let latestHistoryId = state?.history_id || null;
  const uploadJwt = await worker.uploadTokenFor(setup);

  // Routing context: store-code map + per-store upload tokens (cached)
  const tokens = new Map([[storeId, uploadJwt]]);
  const ctx = {
    uploadJwt,
    codeMap: await loadStoreCodeMap(),
    tokenFor: async (sid) => {
      if (!tokens.has(sid)) {
        const [users] = await db.execute(
          `SELECT id, username, role FROM users WHERE store_id = ? AND role = 'store_manager' LIMIT 1`,
          [sid]
        );
        const u = users[0];
        if (!u) throw new Error(`no store_manager user for store ${sid}`);
        tokens.set(sid, jwt.sign(
          { id: u.id, username: u.username, role: 'store_manager', store_id: sid },
          getJwtSecret(),
          { expiresIn: '6h' }
        ));
      }
      return tokens.get(sid);
    },
  };

  for (const id of fresh) {
    try {
      const r = await processMessage(setup, id, ctx);
      uploaded += r.uploaded; skipped += r.skipped; failed += r.failed; processed++;
      if (r.uploaded > 0 && r.docType === 'invoice') invUp += r.uploaded;
      else if (r.uploaded > 0 && r.docType === 'crdr') crdrUp += r.uploaded;
      else if (r.uploaded > 0 && r.docType === 'ros') rosUp += r.uploaded;
      if (r.historyId) latestHistoryId = r.historyId;
      seen.add(id);
    } catch (err) {
      failed++;
      logger.warn(`[sync] store ${storeId} msg ${id} failed: ${err.message}`);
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
    ).catch((e) => logger.warn(`[sync] daily rollup failed store ${storeId}:`, e.message));
  }

  return { storeId, processed, uploaded, skipped, failed };
};

// Sync every store that has Gmail credentials (OAuth token or app password).
// Sequential — gentle on quota.
const syncAllStores = async () => {
  await ensureSyncTable();
  const [setups] = await db.execute(
    `SELECT s.* FROM store_setups s
     WHERE (s.oauth_refresh_token IS NOT NULL OR s.gmail_app_password IS NOT NULL)
       AND s.status NOT IN ('draft','pending_oauth')
     ORDER BY s.id`
  );
  const results = [];
  for (const setup of setups) {
    try {
      const r = await syncStore(setup);
      results.push(r);
      logger.info(`[sync] store ${setup.store_id} (${setup.gmail_address}):`, JSON.stringify(r));
    } catch (err) {
      logger.error(`[sync] store ${setup.store_id} failed:`, err.message);
      await saveState(setup.store_id, { status: 'error', last_error: err.message }).catch(() => {});
      results.push({ storeId: setup.store_id, error: err.message });
    }
    await sleep(2000); // space out stores — shared Gmail quota is per-account anyway
  }
  return results;
};

module.exports = { syncAllStores, syncStore, ensureSyncTable, ensureUploadLogTable };
