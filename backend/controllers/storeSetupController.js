const logger = require('../utils/logger').createLogger('storeSetupController');
// Store Setup controller — powers the developer "Store Setup" wizard.
// Step 1 creates the store (+ store_manager login); step 2 saves the Gmail
// app password (IMAP) and kicks off the importer.

const db = require('../config/database');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { purgeStoreData } = require('../utils/purgeStore');
const worker = require('../jobs/storeSetupWorker');

let tablesEnsured = false;
const ensureSetupTables = async () => {
  if (tablesEnsured) return;
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'database', 'migrations', '003_store_setup.sql'),
    'utf8'
  );
  // Strip -- comments FIRST (they may contain semicolons), then split statements
  const noComments = sql
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
  for (const stmt of noComments.split(';').map((s) => s.trim()).filter(Boolean)) {
    await db.execute(stmt);
  }
  // Column added after initial release — safe ALTER for existing installs
  try {
    await db.execute(`ALTER TABLE store_setups ADD COLUMN sender_email VARCHAR(255) DEFAULT NULL AFTER gmail_address`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  try {
    await db.execute(`ALTER TABLE store_setup_tasks ADD COLUMN failed_message_ids MEDIUMTEXT DEFAULT NULL AFTER skipped_count`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  for (const col of [
    `retry_ids MEDIUMTEXT DEFAULT NULL`,
    `retry_pos INT NOT NULL DEFAULT 0`,
    `retry_done INT NOT NULL DEFAULT 0`,
    `retry_total INT NOT NULL DEFAULT 0`,
    `retry_ok INT NOT NULL DEFAULT 0`,
    `retry_bad INT NOT NULL DEFAULT 0`,
    `retry_skip INT NOT NULL DEFAULT 0`,
  ]) {
    try {
      await db.execute(`ALTER TABLE store_setup_tasks ADD COLUMN ${col}`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }
  // Per-file outcome log — powers the task drill-down (filename + status + error)
  await db.execute(`CREATE TABLE IF NOT EXISTS store_setup_item_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    setup_id INT NOT NULL,
    task_id INT NOT NULL,
    message_id VARCHAR(255) NOT NULL,
    filename VARCHAR(500) DEFAULT NULL,
    status VARCHAR(20) NOT NULL,
    detail TEXT DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_setup (setup_id),
    INDEX idx_task (task_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  try {
    await db.execute(`ALTER TABLE store_setups ADD COLUMN extra_senders JSON DEFAULT NULL AFTER sender_email`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  try {
    await db.execute(`ALTER TABLE store_setups ADD COLUMN run_kind VARCHAR(20) NOT NULL DEFAULT 'import'`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  // Non-inbox backfill runs are additional setups per store — the
  // one-setup-per-store unique key must go (ignored if already dropped).
  try {
    await db.execute(`ALTER TABLE store_setups DROP INDEX uq_setup_store`);
  } catch (e) {
    if (e.code !== 'ER_CANT_DROP_FIELD_OR_KEY') throw e;
  }
  tablesEnsured = true;
};

const newBirthdayToken = () => crypto.randomBytes(16).toString('hex');

const publicSetup = (row) => {
  if (!row) return row;
  const { gmail_app_password, oauth_refresh_token, ...rest } = row;
  return {
    ...rest,
    gmail_connected: !!gmail_app_password,
    has_app_password: !!gmail_app_password,
    years: typeof row.years === 'string' ? JSON.parse(row.years) : row.years,
  };
};

// POST /api/store-setup — step 1: create store + setup record
const createSetup = async (req, res) => {
  try {
    await ensureSetupTables();
    const { store_code, store_name, location, password } = req.body || {};
    if (!store_code || !password) {
      return res.status(400).json({ success: false, error: 'Store ID and password are required' });
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const [existing] = await conn.execute('SELECT id FROM stores WHERE store_code = ?', [store_code]);
      if (existing.length) {
        await conn.rollback();
        return res.status(400).json({ success: false, error: `Store code ${store_code} already exists` });
      }
      const [existingUser] = await conn.execute('SELECT id FROM users WHERE username = ?', [store_code]);
      if (existingUser.length) {
        await conn.rollback();
        return res.status(400).json({ success: false, error: `Username ${store_code} already exists` });
      }

      const [storeResult] = await conn.execute(
        `INSERT INTO stores (store_code, store_name, address, status, birthday_token)
         VALUES (?, ?, ?, 'active', ?)`,
        [store_code, store_name || store_code, location || null, newBirthdayToken()]
      );
      const storeId = storeResult.insertId;

      const hashed = await bcrypt.hash(password, 10);
      await conn.execute(
        `INSERT INTO users (username, password, role, store_id) VALUES (?, ?, 'store_manager', ?)`,
        [store_code, hashed, storeId]
      );

      const [setupResult] = await conn.execute(
        `INSERT INTO store_setups (store_id, status) VALUES (?, 'draft')`,
        [storeId]
      );

      await conn.commit();
      res.json({ success: true, setup_id: setupResult.insertId, store_id: storeId });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (err) {
    logger.error('createSetup error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup — list setups with store info
const listSetups = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute(
      `SELECT s.*, st.store_code, st.store_name,
        (SELECT COUNT(*) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS task_total,
        (SELECT COALESCE(SUM(t.total_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS docs_total,
        (SELECT COALESCE(SUM(t.processed_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS docs_processed,
        (SELECT COALESCE(SUM(t.uploaded_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS docs_uploaded,
        (SELECT COALESCE(SUM(t.failed_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS docs_failed,
        (SELECT COALESCE(SUM(GREATEST(t.total_count - t.processed_count, 0)),0) FROM store_setup_tasks t WHERE t.setup_id = s.id) AS docs_pending,
        (SELECT COALESCE(SUM(t.uploaded_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'invoice') AS inv_uploaded,
        (SELECT COALESCE(SUM(t.uploaded_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'crdr') AS crdr_uploaded,
        (SELECT COALESCE(SUM(t.uploaded_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'ros') AS ros_uploaded,
        (SELECT COALESCE(SUM(t.total_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'invoice') AS inv_total,
        (SELECT COALESCE(SUM(t.total_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'crdr') AS crdr_total,
        (SELECT COALESCE(SUM(t.total_count),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'ros') AS ros_total,
        (SELECT COALESCE(SUM(GREATEST(t.total_count - t.processed_count, 0)),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'invoice') AS inv_pending,
        (SELECT COALESCE(SUM(GREATEST(t.total_count - t.processed_count, 0)),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'crdr') AS crdr_pending,
        (SELECT COALESCE(SUM(GREATEST(t.total_count - t.processed_count, 0)),0) FROM store_setup_tasks t WHERE t.setup_id = s.id AND t.doc_type = 'ros') AS ros_pending
       FROM store_setups s JOIN stores st ON st.id = s.store_id
       ORDER BY s.id DESC`
    );
    res.json({ success: true, setups: rows.map(publicSetup) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup/:id — setup + tasks
const getSetup = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute(
      `SELECT s.*, st.store_code, st.store_name
       FROM store_setups s JOIN stores st ON st.id = s.store_id WHERE s.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const [tasks] = await db.execute(
      'SELECT id, doc_type, year, status, total_count, processed_count, uploaded_count, failed_count, skipped_count, retry_total, retry_done, retry_ok, retry_bad, retry_skip, last_error FROM store_setup_tasks WHERE setup_id = ? ORDER BY year, doc_type',
      [req.params.id]
    );
    res.json({ success: true, setup: publicSetup(rows[0]), tasks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// PATCH /api/store-setup/:id/email-config — step 2
const saveEmailConfig = async (req, res) => {
  try {
    await ensureSetupTables();
    const { gmail_address, gmail_app_password, years, sender_email, extra_senders } = req.body || {};
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const existing = rows[0];
    if (['counting', 'running'].includes(existing.status)) {
      return res.status(400).json({ success: false, error: `Cannot change email config while setup is ${existing.status}` });
    }

    const finalAddress = (gmail_address || existing.gmail_address || '').trim().toLowerCase();
    // Years only matter for the one-time historical import — the edit-config
    // flow no longer asks for them, so keep whatever is already stored.
    const finalYears = Array.isArray(years) && years.length
      ? years.map(Number).filter((y) => y >= 2000 && y <= 2100)
      : (typeof existing.years === 'string' ? JSON.parse(existing.years || '[]') : (existing.years || []));

    if (!finalAddress) {
      return res.status(400).json({ success: false, error: 'Gmail address is required' });
    }

    let finalSender = sender_email !== undefined ? (sender_email || null) : existing.sender_email;
    if (finalSender && !/.+@.+\..+/.test(finalSender)) {
      return res.status(400).json({ success: false, error: 'Sender address must be a valid email (e.g., receipt@mongini.in) or left empty' });
    }

    // Extra watched senders — same validation as PATCH /:id/senders.
    // Absent = keep existing; [] = clear the list.
    let finalExtras = null;
    if (Array.isArray(extra_senders)) {
      const clean = [...new Set(extra_senders.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
      const bad = clean.filter((e) => !/.+@.+\..+/.test(e));
      if (bad.length) {
        return res.status(400).json({ success: false, error: `Invalid email address(es): ${bad.join(', ')}` });
      }
      finalExtras = JSON.stringify(clean);
    }

    await db.execute(
      `UPDATE store_setups
       SET gmail_address = ?, gmail_app_password = COALESCE(?, gmail_app_password), years = ?, sender_email = ?, extra_senders = COALESCE(?, extra_senders), last_error = NULL
       WHERE id = ?`,
      [finalAddress, gmail_app_password || null, JSON.stringify(finalYears), finalSender, finalExtras, req.params.id]
    );

    // App-password (IMAP) path: verify the login and go straight to 'ready'.
    const [fresh] = await db.execute('SELECT gmail_app_password FROM store_setups WHERE id = ?', [req.params.id]);
    const storedPassword = fresh[0]?.gmail_app_password;
    if (!storedPassword) {
      return res.status(400).json({
        success: false,
        error: 'Gmail app password is required — generate one at myaccount.google.com/apppasswords (needs 2-Step Verification on) and submit it here.',
      });
    }
    try {
      const imap = require('../utils/imapClient');
      await imap.testLogin(finalAddress, storedPassword);
      // 'completed' setups stay completed — editing credentials must not
      // regress the import status (the store is live, not mid-setup).
      await db.execute(
        `UPDATE store_setups SET status = CASE WHEN status = 'completed' THEN 'completed' ELSE 'ready' END, last_error = NULL WHERE id = ?`,
        [req.params.id]
      );
      return res.json({ success: true, ready: true });
    } catch (e) {
      // Clear the rejected password so resubmitting without one doesn't
      // silently reuse the same bad login.
      await db.execute(`UPDATE store_setups SET gmail_app_password = NULL, last_error = ? WHERE id = ?`,
        [`App password login failed: ${e.message}`, req.params.id]);
      return res.status(400).json({
        success: false,
        error: `Could not log in with that app password: ${e.message}. It has been cleared — fix it and try again.`,
      });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/counts — kick off the counting/classification pass
const startCounts = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const s = rows[0];
    if (s.status !== 'ready' && s.status !== 'counting') {
      return res.status(400).json({ success: false, error: `Mailbox not connected yet (status: ${s.status})` });
    }
    worker.startCounting(Number(req.params.id));
    res.json({ success: true, started: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// PATCH /api/store-setup/:id/senders — replace the custom sender watch-list.
// The sync always watches all receipt*@mongini.in addresses; this adds extras.
const updateSenders = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT id FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const raw = Array.isArray(req.body?.extra_senders) ? req.body.extra_senders : [];
    const clean = [...new Set(raw.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
    const bad = clean.filter((e) => !e.includes('@'));
    if (bad.length) {
      return res.status(400).json({ success: false, error: `Invalid email address(es): ${bad.join(', ')}` });
    }
    await db.execute('UPDATE store_setups SET extra_senders = ? WHERE id = ?', [JSON.stringify(clean), req.params.id]);
    res.json({ success: true, extra_senders: clean });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/start — begin download+upload
const startSetup = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const s = rows[0];
    // 'running' is allowed so a dead/zombie worker can be re-kicked — the
    // worker's own in-flight guard makes this a no-op when it's alive.
    if (!['ready', 'completed', 'failed', 'cancelled', 'running'].includes(s.status)) {
      return res.status(400).json({ success: false, error: `Cannot start from status: ${s.status}` });
    }
    const [taskRows] = await db.execute(
      `SELECT COUNT(*) c FROM store_setup_tasks WHERE setup_id = ? AND status = 'counted' AND total_count > 0`,
      [req.params.id]
    );
    if (!taskRows[0].c) {
      return res.status(400).json({ success: false, error: 'No counted emails found — run counts first' });
    }
    await db.execute(`UPDATE store_setups SET cancel_requested = 0 WHERE id = ?`, [req.params.id]);
    worker.startProcessing(Number(req.params.id));
    res.json({ success: true, started: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/retry-failed — reprocess tasks that had failures.
// Resets the dispatch cursor so every message is re-fetched; the upload
// endpoints dedupe, so already-imported docs just count as skipped.
const retryFailed = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const [tasks] = await db.execute(
      `SELECT * FROM store_setup_tasks WHERE setup_id = ? AND failed_count > 0`,
      [req.params.id]
    );
    if (!tasks.length) {
      return res.status(400).json({ success: false, error: 'No tasks with failures to retry' });
    }
    let scoped = 0;
    for (const t of tasks) {
      // Retry ONLY the messages that failed — not the whole task
      let failedIds = null;
      try { failedIds = JSON.parse(t.failed_message_ids || 'null'); } catch { failedIds = null; }
      if (Array.isArray(failedIds) && failedIds.length) {
        scoped++;
        await db.execute(
          `UPDATE store_setup_tasks SET status = 'pending', message_ids = ?, total_count = ?,
           processed_index = 0, processed_count = 0, uploaded_count = 0, failed_count = 0,
           skipped_count = 0, failed_message_ids = NULL, last_error = NULL, finished_at = NULL,
           retry_ids = NULL, retry_pos = 0, retry_done = 0, retry_total = 0,
           retry_ok = 0, retry_bad = 0, retry_skip = 0
           WHERE id = ?`,
          [JSON.stringify(failedIds), failedIds.length, t.id]
        );
      } else {
        // No per-message ids recorded (older runs) — full task reprocess
        await db.execute(
          `UPDATE store_setup_tasks SET status = 'pending', processed_index = 0, processed_count = 0,
           failed_count = 0, last_error = NULL, finished_at = NULL,
           retry_ids = NULL, retry_pos = 0, retry_done = 0, retry_total = 0,
           retry_ok = 0, retry_bad = 0, retry_skip = 0 WHERE id = ?`,
          [t.id]
        );
      }
    }
    await db.execute(`UPDATE store_setups SET status = 'running', cancel_requested = 0, last_error = NULL WHERE id = ?`, [req.params.id]);
    worker.startProcessing(Number(req.params.id));
    res.json({ success: true, retried_tasks: tasks.length, scoped_tasks: scoped });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup/:id/item-logs?task_id= — per-file outcomes for the
// task drill-down popup (uploaded/skipped/failed + filename + error).
const getItemLogs = async (req, res) => {
  try {
    await ensureSetupTables();
    const taskId = Number(req.query.task_id);
    // task_id is REQUIRED — without it this would leak every task's logs
    // for the setup into one dialog.
    if (!taskId || !Number.isFinite(taskId)) {
      return res.status(400).json({ success: false, error: 'task_id query param required' });
    }
    // Verify the task actually belongs to this setup before returning rows
    const [taskCheck] = await db.execute(
      'SELECT id FROM store_setup_tasks WHERE id = ? AND setup_id = ?',
      [taskId, req.params.id]
    );
    if (!taskCheck.length) {
      return res.status(404).json({ success: false, error: 'Task not found for this setup' });
    }
    const [rows] = await db.execute(
      `SELECT id, task_id, message_id, filename, status, detail, created_at
       FROM store_setup_item_log WHERE setup_id = ? AND task_id = ?
       ORDER BY id DESC LIMIT 2000`,
      [req.params.id, taskId]
    );
    res.json({ success: true, logs: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// Skips that can NEVER succeed on retry — pure dedupe and structural
// problems. Skips carrying an error indicator (deadlock, duplicate key,
// timeout...) ARE retryable even though the endpoint labeled them "no new".
const SKIP_PERMANENT = [
  /^already uploaded:/i,
  /^no new [\w -]+ uploaded\.?\s*$/i,
  /no pdf attachments/i,
  /empty attachment/i,
  /subject is .+expected/i,
];
const SKIP_ERRORISH = /deadlock|duplicate entry|econn|etimedout|timed?\s?out|socket|econnreset|epipe|enotfound|eai_again|http \d|exception|failed/i;
// "already exists from a different file/PDF" skips are the ROS-stub case —
// the real document was blocked by an auto-created stub and now replaces it,
// so these ARE worth re-delivering.
const SKIP_REPASS = /already exists from a different|different pdf|from different file/i;
const skipIsRetryable = (detail) =>
  !!detail && (SKIP_REPASS.test(detail) ||
    (SKIP_ERRORISH.test(detail) && !SKIP_PERMANENT.some((p) => p.test(detail))));

// POST /api/store-setup/:id/retry-task — reprocess ONE task's failed and/or
// retryable-skipped messages as a SIDE retry: the task's main
// processed/total counters are untouched; progress shows in retry_done/
// retry_total and successful uploads still grow uploaded_count.
const retryTask = async (req, res) => {
  try {
    await ensureSetupTables();
    const taskId = Number(req.body?.task_id);
    // scope: 'failed' | 'skipped' | 'all' — the UI offers two buttons.
    // Backward compat: no scope → include_skipped flag decides (default all).
    const scope = ['failed', 'skipped', 'all'].includes(req.body?.scope)
      ? req.body.scope
      : (req.body?.include_skipped === false ? 'failed' : 'all');
    if (!taskId) return res.status(400).json({ success: false, error: 'task_id required' });

    const [tasks] = await db.execute(
      'SELECT * FROM store_setup_tasks WHERE id = ? AND setup_id = ?',
      [taskId, req.params.id]
    );
    if (!tasks.length) return res.status(404).json({ success: false, error: 'Task not found' });
    const t = tasks[0];
    if (t.retry_total > 0 && ['pending', 'counted', 'processing'].includes(t.status)) {
      return res.status(400).json({ success: false, error: `Retry already running (${t.retry_done}/${t.retry_total})` });
    }

    // Latest outcome per (message, file) — rows come id DESC so first seen wins.
    const [logRows] = await db.execute(
      'SELECT message_id, filename, status, detail FROM store_setup_item_log WHERE task_id = ? ORDER BY id DESC',
      [taskId]
    );
    const seenFiles = new Set();
    const perMsg = new Map(); // message_id -> { failed, skipped } (any retryable row)
    for (const r of logRows) {
      const key = `${r.message_id}|${r.filename || ''}`;
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      const m = perMsg.get(r.message_id) || { failed: false, skipped: false };
      if (r.status === 'failed') m.failed = true;
      else if (r.status === 'skipped' && skipIsRetryable(r.detail)) m.skipped = true;
      perMsg.set(r.message_id, m);
    }

    const wantsFailed = scope === 'failed' || scope === 'all';
    const wantsSkipped = scope === 'skipped' || scope === 'all';
    const retryIds = [...perMsg.entries()]
      .filter(([, m]) => (wantsFailed && m.failed) || (wantsSkipped && m.skipped))
      .map(([id]) => id);

    let ids = retryIds;
    let decFailed = 0;
    let decSkipped = 0;
    if (ids.length) {
      // Pre-decrement the counters for messages entering retry — outcomes
      // re-increment them, so a skip→upload moves skipped→uploaded cleanly.
      const retrySet = new Set(ids);
      for (const [id, m] of perMsg) {
        if (!retrySet.has(id)) continue;
        if (wantsFailed && m.failed) decFailed++;
        if (wantsSkipped && m.skipped) decSkipped++;
      }
    } else {
      // Fallback for tasks processed before item logging existed
      try {
        const parsed = JSON.parse(t.failed_message_ids || 'null');
        if (Array.isArray(parsed) && scope !== 'skipped') ids = parsed;
      } catch { /* ignore */ }
      if (!ids.length && ((scope !== 'skipped' && t.failed_count > 0) || (wantsSkipped && t.skipped_count > 0))) {
        // No per-message info anywhere — last resort: full task reprocess
        // through the normal path (dedupe makes re-uploads cheap skips).
        await db.execute(
          `UPDATE store_setup_tasks SET status = 'pending', processed_index = 0, processed_count = 0,
           failed_count = 0, skipped_count = 0, failed_message_ids = NULL,
           last_error = NULL, finished_at = NULL WHERE id = ?`,
          [taskId]
        );
        await db.execute(
          `UPDATE store_setups SET status = 'running', cancel_requested = 0, last_error = NULL WHERE id = ?`,
          [req.params.id]
        );
        worker.startProcessing(Number(req.params.id));
        return res.json({ success: true, mode: 'full' });
      }
    }

    if (!ids.length) {
      return res.status(400).json({ success: false, error: 'Nothing retryable in this task' });
    }

    await db.execute(
      `UPDATE store_setup_tasks SET status = 'pending',
       retry_ids = ?, retry_total = ?, retry_pos = 0, retry_done = 0,
       retry_ok = 0, retry_bad = 0, retry_skip = 0,
       failed_count = GREATEST(failed_count - ?, 0),
       skipped_count = GREATEST(skipped_count - ?, 0),
       last_error = NULL, finished_at = NULL
       WHERE id = ?`,
      [JSON.stringify(ids), ids.length, decFailed, decSkipped, taskId]
    );

    await db.execute(
      `UPDATE store_setups SET status = 'running', cancel_requested = 0, last_error = NULL WHERE id = ?`,
      [req.params.id]
    );
    worker.startProcessing(Number(req.params.id));
    res.json({ success: true, mode: 'retry', retry_count: ids.length, scope });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/repass-skipped — re-deliver every retryable
// skipped message across ALL tasks of this setup in one worker run.
// Covers the ROS-stub case ("already exists from a different file") plus
// errorish skips; true duplicates stay excluded.
const repassSkipped = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    const setup = rows[0];
    if (['counting', 'running'].includes(setup.status)) {
      return res.status(400).json({ success: false, error: 'Import is still running — wait for it to finish' });
    }

    const [tasks] = await db.execute(
      'SELECT * FROM store_setup_tasks WHERE setup_id = ? ORDER BY id',
      [req.params.id]
    );

    let queued = 0, tasksQueued = 0;
    for (const t of tasks) {
      // Skip tasks with a retry already in flight
      if (t.retry_total > 0 && ['pending', 'counted', 'processing'].includes(t.status)) continue;
      const [logRows] = await db.execute(
        'SELECT message_id, filename, status, detail FROM store_setup_item_log WHERE task_id = ? ORDER BY id DESC',
        [t.id]
      );
      const seenFiles = new Set();
      const msgIds = new Set();
      for (const r of logRows) {
        const key = `${r.message_id}|${r.filename || ''}`;
        if (seenFiles.has(key)) continue;
        seenFiles.add(key);
        if (r.status === 'skipped' && skipIsRetryable(r.detail)) msgIds.add(r.message_id);
      }
      if (!msgIds.size) continue;
      const ids = [...msgIds];
      await db.execute(
        `UPDATE store_setup_tasks SET status = 'pending',
         retry_ids = ?, retry_total = ?, retry_pos = 0, retry_done = 0,
         retry_ok = 0, retry_bad = 0, retry_skip = 0,
         skipped_count = GREATEST(skipped_count - ?, 0),
         last_error = NULL, finished_at = NULL
         WHERE id = ?`,
        [JSON.stringify(ids), ids.length, ids.length, t.id]
      );
      queued += ids.length;
      tasksQueued++;
    }

    if (!queued) {
      return res.status(400).json({ success: false, error: 'Nothing to re-pass — no retryable skipped files' });
    }

    await db.execute(
      `UPDATE store_setups SET status = 'running', cancel_requested = 0, last_error = NULL WHERE id = ?`,
      [req.params.id]
    );
    worker.startProcessing(Number(req.params.id));
    res.json({ success: true, mode: 'repass', messages: queued, tasks: tasksQueued });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/skip — abandon remaining uploads, mark complete.
// Whatever was already uploaded stays; pending/processing tasks are skipped.
const skipSetup = async (req, res) => {
  try {
    await ensureSetupTables();
    const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Setup not found' });
    await db.execute(`UPDATE store_setups SET cancel_requested = 1 WHERE id = ?`, [req.params.id]);
    await db.execute(
      `UPDATE store_setup_tasks SET status = 'skipped', finished_at = NOW()
       WHERE setup_id = ? AND status IN ('pending','counted','processing','cancelled','failed')`,
      [req.params.id]
    );
    await db.execute(`UPDATE store_setups SET status = 'completed', cancel_requested = 0 WHERE id = ?`, [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/:id/cancel — request cancellation (checked between messages)
const cancelSetup = async (req, res) => {
  try {
    await ensureSetupTables();
    await db.execute(
      `UPDATE store_setups SET cancel_requested = 1, status = 'cancelled' WHERE id = ?`,
      [req.params.id]
    );
    await db.execute(
      `UPDATE store_setup_tasks SET status = 'cancelled', finished_at = NOW()
       WHERE setup_id = ? AND status IN ('pending','counted','processing')`,
      [req.params.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// DELETE /api/store-setup/:id — remove the setup (cascades tasks). Also removes
// the store + its login, but only if the store has no transactional data
// (same guard as storeController.deleteStore); otherwise the store is kept.
const deleteSetup = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await ensureSetupTables();
    await connection.beginTransaction();

    const [rows] = await connection.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, error: 'Setup not found' });
    }
    const setup = rows[0];
    const storeId = setup.store_id;

    // Non-inbox runs share the store with its real import setup — deleting
    // one must NEVER touch the store or its data. Remove only the run.
    if (setup.run_kind === 'noninbox') {
      await connection.execute(
        `UPDATE store_setups SET cancel_requested = 1, status = 'cancelled' WHERE id = ?`,
        [setup.id]
      );
      await connection.execute('DELETE FROM store_setup_item_log WHERE setup_id = ?', [setup.id]);
      await connection.execute('DELETE FROM store_setup_tasks WHERE setup_id = ?', [setup.id]);
      await connection.execute('DELETE FROM store_setups WHERE id = ?', [setup.id]);
      await connection.commit();
      return res.json({ success: true, store_deleted: false, note: 'Non-inbox run deleted — store untouched' });
    }

    // Stop any running work first
    await connection.execute(
      `UPDATE store_setups SET cancel_requested = 1, status = 'cancelled' WHERE id = ?`,
      [setup.id]
    );
    await connection.execute('DELETE FROM store_setup_tasks WHERE setup_id = ?', [setup.id]);
    await connection.execute('DELETE FROM store_setups WHERE id = ?', [setup.id]);

    // Fully remove the store + login + ALL its data so the Store ID is free
    // to reuse. Setup-created stores only contain imported/demo data.
    const [st] = await connection.execute('SELECT store_code FROM stores WHERE id = ?', [storeId]);
    await purgeStoreData(connection, storeId, st[0]?.store_code);
    await connection.execute('DELETE FROM stores WHERE id = ?', [storeId]);

    await connection.commit();
    res.json({ success: true, store_deleted: true });
  } catch (err) {
    await connection.rollback();
    res.status(500).json({ success: false, error: err.message });
  } finally {
    connection.release();
  }
};

// POST /api/store-setup/:id/reset — wipe ALL imported data for the store and
// reset the setup so Start-again re-imports from scratch. Keeps the store
// row, its login (users), Gmail credentials and sync config.
const RESET_KEEP_TABLES = new Set([
  'users', 'stores', 'store_setups', 'store_email_sync', 'store_email_sync_daily',
  // Shared catalog — products are global by item_code across ALL stores;
  // deleting a store's product rows would orphan other stores' references.
  'products', 'product_gst_history', 'product_price_changes',
]);
const resetSetup = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await ensureSetupTables();
    const [rows] = await connection.execute('SELECT * FROM store_setups WHERE id = ?', [req.params.id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, error: 'Setup not found' });
    }
    const setup = rows[0];
    const storeId = setup.store_id;

    // Non-inbox runs share the store with its real import — "reset" here
    // only clears THIS run's tasks so it can recount. Store data and the
    // ongoing-sync state belong to the real setup and stay untouched.
    if (setup.run_kind === 'noninbox') {
      await connection.execute(
        `UPDATE store_setups SET cancel_requested = 1, status = 'cancelled' WHERE id = ?`,
        [setup.id]
      );
      await connection.beginTransaction();
      await connection.execute('DELETE FROM store_setup_item_log WHERE setup_id = ?', [setup.id]);
      await connection.execute('DELETE FROM store_setup_tasks WHERE setup_id = ?', [setup.id]);
      await connection.execute(
        `UPDATE store_setups SET status = 'ready', last_error = NULL, cancel_requested = 0 WHERE id = ?`,
        [setup.id]
      );
      await connection.commit();
      return res.json({ success: true });
    }

    // Stop any running work first — workers check cancel between messages
    await connection.execute(
      `UPDATE store_setups SET cancel_requested = 1, status = 'cancelled' WHERE id = ?`,
      [setup.id]
    );

    await connection.beginTransaction();
    const [st] = await connection.execute('SELECT store_code FROM stores WHERE id = ?', [storeId]);
    // storeCode=null → device_tokens (app logins) are preserved too
    await purgeStoreData(connection, storeId, null, RESET_KEEP_TABLES);

    // Setup-scoped rows don't have store_id — remove explicitly
    await connection.execute('DELETE FROM store_setup_item_log WHERE setup_id = ?', [setup.id]);
    await connection.execute('DELETE FROM store_setup_tasks WHERE setup_id = ?', [setup.id]);
    // Fresh sync state — otherwise seen_ids would block re-upload of docs
    // the purge just removed (bulk re-import covers the full history anyway)
    await connection.execute('DELETE FROM store_email_sync WHERE store_id = ?', [storeId]).catch(() => {});
    await connection.execute('DELETE FROM store_email_sync_daily WHERE store_id = ?', [storeId]).catch(() => {});

    await connection.execute(
      `UPDATE store_setups SET status = 'ready', last_error = NULL, cancel_requested = 0 WHERE id = ?`,
      [setup.id]
    );

    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    await connection.rollback();
    res.status(500).json({ success: false, error: err.message });
  } finally {
    connection.release();
  }
};

// POST /api/store-setup/sync-now — kick the ongoing email sync for all stores.
// Auth: super_admin JWT (via router) or x-monitor-token (GitHub Action).
// Runs async — progress is visible in store_email_sync / /monitor.
const syncNow = async (req, res) => {
  try {
    const sync = require('../jobs/storeEmailSync');
    const startedAt = new Date();
    // fire and forget — a full sweep can take minutes across many stores
    sync.syncAllStores()
      .then((results) => {
        logger.debug('[sync] sweep complete:', JSON.stringify(results));
        // Upload report email — this endpoint is what GitHub Actions actually
        // calls, and on Render free tier the hourly cron usually sleeps
        // through its slot, so the mail must hang off real sync runs.
        return require('../jobs/storeSyncJob')
          .sendUploadEmail({ sinceDate: startedAt })
          .catch((e) => logger.error('[sync] upload report failed:', e.message));
      })
      .catch((e) => logger.error('[sync] sweep failed:', e.message));
    res.json({ success: true, started: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/sync-store — trigger the ongoing email sync for ONE
// store only (body: { store_id }). Fire-and-forget like sync-now.
const syncStoreNow = async (req, res) => {
  try {
    const storeId = Number(req.body?.store_id);
    if (!storeId || !Number.isFinite(storeId)) {
      return res.status(400).json({ success: false, error: 'store_id required' });
    }
    const [rows] = await db.execute(
      `SELECT s.* FROM store_setups s
       WHERE s.store_id = ? AND s.gmail_app_password IS NOT NULL AND s.gmail_app_password != ''
         AND s.status NOT IN ('draft','pending_oauth')
         AND COALESCE(s.run_kind, 'import') = 'import'
       ORDER BY s.id DESC LIMIT 1`,
      [storeId]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'No sync-enabled setup found for this store' });
    }
    // Optional `days` lookback — e.g. the edit-config save passes 2 to
    // re-scan the last two days of mail instead of only new arrivals.
    // `force: true` reprocesses messages already in seen_ids — doc-level
    // dedupe at the upload endpoints still skips true duplicates, and
    // previously-skipped files (e.g. ROS-stub replacements) get another pass.
    const days = Number(req.body?.days);
    const force = req.body?.force === true || req.body?.force === 'true' || req.body?.force === 1;
    const opts = {};
    if (Number.isFinite(days) && days > 0) opts.sinceDays = days;
    if (force) opts.ignoreSeen = true;
    const syncOpts = Object.keys(opts).length ? opts : undefined;
    const startedAt = new Date();
    const sync = require('../jobs/storeEmailSync');
    sync.syncStore(rows[0], syncOpts)
      .then((r) => {
        logger.debug('[sync-store] done:', JSON.stringify(r));
        return require('../jobs/storeSyncJob')
          .sendUploadEmail({ sinceDate: startedAt, storeId })
          .catch((e) => logger.error('[sync-store] upload report failed:', e.message));
      })
      .catch((e) => logger.error('[sync-store] failed:', e.message));
    res.json({ success: true, started: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup/sync-status — per-store ongoing email sync state
const syncStatus = async (req, res) => {
  try {
    const sync = require('../jobs/storeEmailSync');
    await sync.ensureSyncTable();
    const [rows] = await db.execute(
      `SELECT ses.*, st.store_code, st.store_name, s.id AS setup_id, s.gmail_address, s.sender_email, s.extra_senders, s.status AS setup_status
       FROM store_setups s
       JOIN stores st ON st.id = s.store_id
       LEFT JOIN store_email_sync ses ON ses.store_id = s.store_id
       WHERE s.gmail_app_password IS NOT NULL AND s.gmail_app_password != ''
         AND COALESCE(s.run_kind, 'import') = 'import'
       ORDER BY s.store_id`
    );
    // A 'syncing' status older than 10 min means the run died mid-sync
    // (deploy/restart) — report it as idle so the UI doesn't lie.
    const staleMs = 10 * 60 * 1000;
    const now = Date.now();
    const stores = rows.map((r) => {
      if (r.status === 'syncing' && r.updated_at && now - new Date(r.updated_at).getTime() > staleMs) {
        return { ...r, status: 'idle' };
      }
      return r;
    });

    // Attach today + yesterday (IST) per-day sync stats
    const istDay = (offsetDays = 0) => {
      const d = new Date(Date.now() + offsetDays * 86400000);
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    };
    const days = [istDay(0), istDay(-1)];
    const storeIds = stores.map((s) => s.store_id);
    const dailyByStore = {};
    if (storeIds.length) {
      const [daily] = await db.execute(
        `SELECT store_id, day, emails, uploaded, inv, crdr, ros FROM store_email_sync_daily
         WHERE store_id IN (${storeIds.map(() => '?').join(',')}) AND day IN (?, ?)`,
        [...storeIds, ...days]
      ).catch(() => [[]]);
      for (const d of daily) {
        (dailyByStore[d.store_id] = dailyByStore[d.store_id] || {})[d.day] = d;
      }
    }
    for (const s of stores) {
      s.daily = days.map((day) => {
        const d = dailyByStore[s.store_id]?.[day];
        return { day, emails: d?.emails || 0, uploaded: d?.uploaded || 0, inv: d?.inv || 0, crdr: d?.crdr || 0, ros: d?.ros || 0 };
      });
    }
    res.json({ success: true, stores });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/run-sync — manual trigger for the hourly sync job:
// runs syncAllStores AND emails the per-store run summary when done.
// Super admin only (router-level). Fire-and-forget like sync-now.
const runSync = async (req, res) => {
  try {
    const job = require('../jobs/storeSyncJob');
    job.runAndReport()
      .then(() => logger.debug('[run-sync] manual run complete'))
      .catch((e) => logger.error('[run-sync] manual run failed:', e.message));
    res.json({ success: true, started: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup/uploads-today?date=YYYY-MM-DD — live per-file upload
// feed for the ongoing email sync (defaults to today, IST). Powers the
// "Uploads today" tracker on the Email Sync tab.
const uploadsToday = async (req, res) => {
  try {
    const sync = require('../jobs/storeEmailSync');
    await sync.ensureUploadLogTable();

    const istDay = (offsetDays = 0) => {
      const d = new Date(Date.now() + offsetDays * 86400000);
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    };
    let day = istDay(0);
    if (req.query.date && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)) day = req.query.date;

    // `day` is the explicit IST calendar date stamped at insert time —
    // immune to MySQL session timezone quirks on the TIMESTAMP column.
    const [rows] = await db.execute(
      `SELECT l.id, l.store_id, l.source_store_id, l.doc_type, l.filename, l.message_id,
              l.status, l.detail, l.uploaded_at,
              st.store_code, st.store_name,
              ss.store_code AS source_store_code
       FROM store_upload_log l
       LEFT JOIN stores st ON st.id = l.store_id
       LEFT JOIN stores ss ON ss.id = l.source_store_id
       WHERE l.day = ?
       ORDER BY l.uploaded_at DESC, l.id DESC
       LIMIT 1000`,
      [day]
    );

    // uploaded_at is stored in server-local time; the table was created with
    // TIMESTAMP DEFAULT CURRENT_TIMESTAMP — treat the day filter in the same
    // frame the rows were written (IST on Render). Return ISO strings.
    const uploads = rows.map((r) => ({ ...r, uploaded_at: r.uploaded_at ? new Date(r.uploaded_at).toISOString() : null }));
    const summary = uploads.reduce((acc, u) => {
      acc.total++;
      if (u.status === 'uploaded') acc.uploaded++;
      else if (u.status === 'duplicate') acc.duplicate++;
      else if (u.status === 'failed') acc.failed++;
      return acc;
    }, { total: 0, uploaded: 0, duplicate: 0, failed: 0 });

    res.json({ success: true, day, uploads, summary });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// GET /api/store-setup/monitor — for the GitHub Action monitor (token-gated, not JWT)
const monitorStatus = async (req, res) => {
  try {
    const token = req.headers['x-monitor-token'];
    if (!process.env.SETUP_MONITOR_TOKEN || token !== process.env.SETUP_MONITOR_TOKEN) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    await ensureSetupTables();
    const [setups] = await db.execute(
      `SELECT s.id, s.store_id, st.store_code, s.status, s.last_error, s.updated_at
       FROM store_setups s JOIN stores st ON st.id = s.store_id
       WHERE s.status IN ('counting','running','failed') ORDER BY s.updated_at DESC`
    );
    const [tasks] = await db.execute(
      `SELECT t.setup_id, t.doc_type, t.year, t.status, t.total_count, t.processed_count,
              t.uploaded_count, t.failed_count, t.skipped_count, t.last_error
       FROM store_setup_tasks t JOIN store_setups s ON s.id = t.setup_id
       WHERE s.status IN ('counting','running','failed')
       ORDER BY t.setup_id, t.year, t.doc_type`
    );
    res.json({ success: true, setups, tasks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// POST /api/store-setup/noninbox — start an archived/labeled-mail backfill
// for an EXISTING store. Creates a run_kind='noninbox' setup row that copies
// the store's Gmail credentials, counts only mail absent from INBOX (All
// Mail minus INBOX, per year), then auto-chains into upload. The run shows
// up in the import list with the same counts/progress UI as a normal import.
const startNonInbox = async (req, res) => {
  try {
    await ensureSetupTables();
    const storeId = Number(req.body?.store_id);
    const years = [...new Set(
      (Array.isArray(req.body?.years) ? req.body.years : [])
        .map((y) => Number(y))
        .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100)
    )].sort((a, b) => a - b);
    if (!Number.isFinite(storeId) || storeId <= 0) {
      return res.status(400).json({ success: false, error: 'store_id required' });
    }
    if (!years.length) {
      return res.status(400).json({ success: false, error: 'Select at least one year' });
    }
    const [src] = await db.execute(
      `SELECT id, gmail_address, gmail_app_password, sender_email, extra_senders
       FROM store_setups
       WHERE store_id = ? AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
       ORDER BY id DESC LIMIT 1`,
      [storeId]
    );
    if (!src.length) {
      return res.status(404).json({ success: false, error: 'No Gmail setup found for this store' });
    }
    const [active] = await db.execute(
      `SELECT id, status FROM store_setups
       WHERE store_id = ? AND run_kind = 'noninbox' AND status IN ('counting','ready','running')`,
      [storeId]
    );
    if (active.length) {
      return res.status(409).json({
        success: false,
        error: `A non-inbox run is already ${active[0].status} for this store (setup #${active[0].id})`,
      });
    }
    const [ins] = await db.execute(
      `INSERT INTO store_setups
       (store_id, gmail_address, gmail_app_password, sender_email, extra_senders, years, status, run_kind)
       VALUES (?, ?, ?, ?, ?, ?, 'ready', 'noninbox')`,
      [
        storeId, src[0].gmail_address, src[0].gmail_app_password,
        src[0].sender_email ?? null, src[0].extra_senders ?? null,
        JSON.stringify(years),
      ]
    );
    const setupId = ins.insertId;
    worker.startCounting(setupId);
    res.json({ success: true, setup_id: setupId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
};

module.exports = {
  createSetup,
  listSetups,
  getSetup,
  saveEmailConfig,
  startCounts,
  startSetup,
  startNonInbox,
  retryFailed,
  retryTask,
  repassSkipped,
  getItemLogs,
  resetSetup,
  skipSetup,
  cancelSetup,
  deleteSetup,
  syncNow,
  syncStoreNow,
  syncStatus,
  uploadsToday,
  runSync,
  updateSenders,
  monitorStatus,
};
