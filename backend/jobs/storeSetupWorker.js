const logger = require('../utils/logger').createLogger('storeSetupWorker');
// Store Setup worker — runs INSIDE the Express process.
// Phases per setup:
//   counting: for each selected year, search the store's Gmail mailbox over
//             IMAP (app password), fetch subjects, classify into
//             invoice/crdr/ros buckets, store message UIDs on each task.
//   running:  for each task, iterate stored message UIDs from
//             processed_index, fetch full message, download PDF attachments,
//             POST them to the existing upload endpoints (self HTTP),
//             update progress.
// Resumable: message_ids + processed_index persist in DB, so a restart or
// redeploy picks up where it left off (resumeActiveSetups on boot).
// Cancel: setup.cancel_requested is checked between messages.

const db = require('../config/database');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');
const imap = require('../utils/imapClient');

// Mailbox auth: IMAP with the store's Gmail app password — the only
// supported path (OAuth was removed; app passwords never expire).
const useImap = (setup) => !!setup.gmail_app_password;

const DOC_TYPES = ['invoice', 'crdr', 'ros'];

// Senders watched during bulk counting — sender_email plus any extra_senders
// the user added for this store (same set the ongoing sync uses, minus the
// global receipt*@mongini.in list: counting must NOT widen the filter or a
// shared Gmail would import other stores' docs). Empty = no FROM filter.
const setupSenders = (setup) => {
  const list = [];
  if (setup.sender_email) list.push(String(setup.sender_email).trim().toLowerCase());
  let extra = [];
  try { extra = JSON.parse(setup.extra_senders || '[]'); } catch { extra = []; }
  for (const e of Array.isArray(extra) ? extra : []) {
    const v = String(e || '').trim().toLowerCase();
    if (v) list.push(v);
  }
  return [...new Set(list)];
};

// Subject markers — mirrors the Python scripts in /invoice
const SUBJECT_MATCH = {
  invoice: ['INVOICE-EMAIL', 'INVOICE NO'],
  crdr: ['CRDR-EMAIL', 'CREDIT NOTE'],
  ros: ['ROSRECEIPT-EMAIL', 'RECEIPT NO'],
};

const classifySubject = (subject) => {
  const s = (subject || '').toUpperCase();
  for (const type of DOC_TYPES) {
    if (SUBJECT_MATCH[type].some((m) => s.includes(m))) return type;
  }
  return null;
};

// ---------- small helpers ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const runningSetups = new Set();
let taskColsEnsured = false;
const ensureTaskColumns = async () => {
  if (taskColsEnsured) return;
  try {
    await db.execute(`ALTER TABLE store_setup_tasks ADD COLUMN failed_message_ids MEDIUMTEXT DEFAULT NULL AFTER skipped_count`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  // Retry side-channel: a task retry processes ONLY these message ids and
  // reports progress in retry_done/retry_total — the main processed/total
  // counters stay untouched.
  for (const col of [
    `retry_ids MEDIUMTEXT DEFAULT NULL`,
    `retry_pos INT NOT NULL DEFAULT 0`,
    `retry_done INT NOT NULL DEFAULT 0`,
    `retry_total INT NOT NULL DEFAULT 0`,
    // IMAP folder the task's message UIDs belong to ('[Gmail]/All Mail'
    // for new counts, NULL = legacy INBOX). UIDs are folder-scoped, so
    // processing must reopen the same folder.
    `mailbox VARCHAR(100) DEFAULT NULL`,
  ]) {
    try {
      await db.execute(`ALTER TABLE store_setup_tasks ADD COLUMN ${col}`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }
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
  taskColsEnsured = true;
};

// Per-file outcome rows — surfaced in the task drill-down popup.
// One row per (task, message, filename): a re-process REPLACES the old row
// so the dialog always shows the latest outcome, never duplicates.
// Fire-and-forget safe: logging must never break the import loop.
const logItem = async (setupId, taskId, messageId, filename, status, detail) => {
  const fname = filename ? String(filename).slice(0, 490) : '';
  try {
    await db.execute(
      `DELETE FROM store_setup_item_log WHERE task_id = ? AND message_id = ? AND COALESCE(filename, '') = ?`,
      [taskId, String(messageId).slice(0, 250), fname]
    );
    await db.execute(
      `INSERT INTO store_setup_item_log (setup_id, task_id, message_id, filename, status, detail)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [setupId, taskId, String(messageId).slice(0, 250), fname || null, status, detail ? String(detail).slice(0, 1000) : null]
    );
  } catch (e) {
    logger.warn(`[setup] item log write failed: ${e.message}`);
  }
};

const getSetup = async (setupId) => {
  const [rows] = await db.execute('SELECT * FROM store_setups WHERE id = ?', [setupId]);
  return rows[0] || null;
};

const getTasks = async (setupId) => {
  const [rows] = await db.execute(
    'SELECT * FROM store_setup_tasks WHERE setup_id = ? ORDER BY year, doc_type',
    [setupId]
  );
  return rows;
};

const isCancelled = async (setupId) => {
  const s = await getSetup(setupId);
  return !s || s.status === 'cancelled' || s.cancel_requested === 1;
};

const markCancelled = async (setupId) => {
  // Don't clobber 'completed' — skipSetup sets that before cancelling workers
  await db.execute(
    `UPDATE store_setups SET status = 'cancelled', cancel_requested = 1 WHERE id = ? AND status != 'completed'`,
    [setupId]
  );
  await db.execute(
    `UPDATE store_setup_tasks SET status = 'cancelled', finished_at = NOW()
     WHERE setup_id = ? AND status IN ('pending','counted','processing')`,
    [setupId]
  );
};

const refreshSetupStatus = async (setupId) => {
  const [all] = await db.execute(
    'SELECT COUNT(*) AS total, SUM(status IN ("completed","skipped")) AS done, SUM(status = "failed") AS failed FROM store_setup_tasks WHERE setup_id = ?',
    [setupId]
  );
  const { total, done, failed } = all[0];
  let status;
  const setup = await getSetup(setupId);
  if (setup.cancel_requested) status = 'cancelled';
  else if (Number(done) === Number(total)) status = 'completed';
  else if (Number(done) + Number(failed) === Number(total)) status = 'failed';
  else status = 'running';
  await db.execute('UPDATE store_setups SET status = ? WHERE id = ?', [status, setupId]);
};

// ---------- counting phase ----------

// For each year: list all message ids from the store's gmail address in that
// year window, fetch each subject (metadata), bucket ids by doc type, and
// write them onto the matching task rows. Resumable per-year.
// IMAP counting: same output as the Gmail path (buckets of message ids per
// doc type per year) but ids are IMAP UIDs. One connection for the whole pass.
const runCountingImap = async (setupId, setup) => {
  await ensureTaskColumns();
  const years = typeof setup.years === 'string' ? JSON.parse(setup.years) : (setup.years || []);
  await db.execute(`UPDATE store_setups SET status = 'counting', last_error = NULL WHERE id = ?`, [setupId]);

  const doneYears = new Set();
  const existing = await getTasks(setupId);
  for (const t of existing) {
    if (['counted', 'processing', 'completed', 'skipped', 'failed'].includes(t.status)) doneYears.add(t.year);
  }
  for (const year of years) {
    for (const type of DOC_TYPES) {
      await db.execute(
        `INSERT INTO store_setup_tasks (setup_id, doc_type, year, status)
         VALUES (?, ?, ?, 'pending')
         ON DUPLICATE KEY UPDATE setup_id = setup_id`,
        [setupId, type, year]
      );
    }
  }

  const conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
  try {
    // Count across All Mail so labeled/archived mail is included, not just
    // INBOX. The opened folder is stored on each task — its UIDs only
    // resolve inside that folder.
    const { name: mailbox } = await imap.openAllMail(conn);
    const senders = setupSenders(setup);

    for (const year of years) {
      if (doneYears.has(year)) continue;
      if (await isCancelled(setupId)) return;

      const criteria = imap.buildCriteria({
        senders,
        since: { y: year, m: 1, d: 1 },
        before: { y: year + 1, m: 1, d: 1 },
      });
      const uids = await imap.searchUids(conn, criteria);
      const metas = await imap.fetchMeta(conn, uids);

      // run_kind 'noninbox': count ONLY mail absent from INBOX — archived
      // or filed under labels/other folders. UIDs are folder-scoped so the
      // diff runs on RFC Message-IDs: fetch INBOX metas for the same
      // window, keep All-Mail messages whose Message-ID isn't in that set.
      let scoped = metas;
      if (setup.run_kind === 'noninbox') {
        if (mailbox === 'INBOX') {
          scoped = []; // no wider folder — nothing can be proven non-INBOX
        } else {
          try {
            await imap.openMailbox(conn, 'INBOX');
            const inboxUids = await imap.searchUids(conn, criteria);
            const inboxMetas = await imap.fetchMeta(conn, inboxUids);
            const inboxIds = new Set(inboxMetas.map((m) => m.messageId).filter(Boolean));
            scoped = metas.filter((m) => m.messageId && !inboxIds.has(m.messageId));
          } finally {
            await imap.openMailbox(conn, mailbox);
          }
        }
      }
      const pdfs = scoped.filter((m) => m.hasPdf);

      const buckets = { invoice: [], crdr: [], ros: [] };
      for (const m of pdfs) {
        const type = classifySubject(m.subject);
        if (type) buckets[type].push(String(m.uid));
      }

      for (const type of DOC_TYPES) {
        await db.execute(
          `UPDATE store_setup_tasks
           SET message_ids = ?, total_count = ?, status = 'counted', mailbox = ?
           WHERE setup_id = ? AND doc_type = ? AND year = ?`,
          [JSON.stringify(buckets[type]), buckets[type].length, mailbox, setupId, type, year]
        );
      }
      logger.info(`[setup ${setupId}] IMAP year ${year} counted (${uids.length} msgs, ${pdfs.length} pdf):`,
        DOC_TYPES.map((t) => `${t}=${buckets[t].length}`).join(' '));
    }
  } finally {
    await imap.end(conn);
  }

  await refreshSetupStatus(setupId).catch(() => {});
  const s = await getSetup(setupId);
  if (s && s.status === 'counting') {
    await db.execute(`UPDATE store_setups SET status = 'ready' WHERE id = ?`, [setupId]);
  }
  // Non-inbox backfill runs chain straight into upload — no manual start.
  const after = await getSetup(setupId);
  if (after?.run_kind === 'noninbox' && after.status === 'ready' && !after.cancel_requested) {
    startProcessing(setupId);
  }
};

const runCounting = async (setupId) => {
  const setup = await getSetup(setupId);
  if (!setup) throw new Error('setup not found');
  if (!setup.gmail_app_password) {
    throw new Error('setup missing Gmail app password — save email config first');
  }
  return runCountingImap(setupId, setup);
};

// ---------- processing phase ----------

const UPLOAD_ROUTES = {
  invoice: { path: '/api/invoices/upload', field: 'file' },
  crdr: { path: '/api/credit-notes/upload', field: 'file' },
  ros: { path: '/api/ros-receipts/upload', field: 'rosReceipt' },
};

const baseUrl = () => `http://127.0.0.1:${process.env.PORT || 5000}`;

// Fresh JWT per upload — the daily session-reset middleware rejects tokens
// issued on a previous IST day, and jobs can run past midnight.
const uploadTokenFor = async (setup) => {
  const [users] = await db.execute(
    `SELECT id, username, role FROM users WHERE store_id = ? AND role = 'store_manager' LIMIT 1`,
    [setup.store_id]
  );
  const u = users[0];
  if (!u) throw new Error(`no store_manager user for store ${setup.store_id}`);
  return jwt.sign(
    { id: u.id, username: u.username, role: 'store_manager', store_id: setup.store_id },
    getJwtSecret(),
    { expiresIn: '6h' }
  );
};

const uploadPdf = async ({ buffer, filename, docType, storeId, token, attempt = 0, sourceRef = null }) => {
  const route = UPLOAD_ROUTES[docType];
  if (!route) throw new Error(`uploadPdf: unknown docType "${docType}"`);
  const safeName = filename ? String(filename) : 'upload.pdf';
  try {
    const form = new FormData();
    form.append('store_id', String(storeId)); // before file so multer parses it first
    // mailparser/IMAP can hand back a binary string — Blob would utf8-encode
    // it and corrupt the PDF. Normalize to bytes first.
    const buf = typeof buffer === 'string' ? Buffer.from(buffer, 'binary') : buffer;
    const bytes = Buffer.isBuffer(buf) ? buf : (buf && typeof buf === 'object' ? Buffer.from(buf) : Buffer.alloc(0));
    form.append(route.field, new Blob([bytes], { type: 'application/pdf' }), safeName);
    // Email-source reference — lets the backend re-fetch this exact attachment
    // from the store's mailbox later (Cloudinary is only a 7-day backup).
    if (sourceRef?.uid) form.append('imap_uid', String(sourceRef.uid));
    if (sourceRef?.messageId) form.append('imap_message_id', String(sourceRef.messageId));
    if (sourceRef?.filename || safeName) form.append('imap_filename', String(sourceRef?.filename || safeName));
    if (sourceRef) form.append('source', 'email');
    const res = await fetch(`${baseUrl()}${route.path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(Number(process.env.UPLOAD_TIMEOUT_MS || 300000)),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
    if (!res.ok) {
      // "No new X uploaded" = every document in the PDF was already in the DB —
      // that's a successful dedupe, not a failure.
      const msg = body?.error || body?.message || text.slice(0, 200);
      // "No new X uploaded" / "Already uploaded" = every document in the PDF
      // was already in the DB — a successful dedupe, not a failure.
      // BUT the endpoint prefixes partial failures with the same phrase
      // ("No new invoices uploaded. ITEM: Deadlock found...") — anything
      // carrying an error indicator is a REAL failure and must be retried.
      // Strip a leading "HTTP 400:"-style prefix first: the status is known
      // from res.status, and the prefix must not trip the error keywords
      // (it once turned "HTTP 400: ROS receipt ... already exists" into a
      // failure instead of a dedupe-skip).
      const cleanMsg = String(msg).replace(/^https?\s*\d{3}\s*:?\s*/i, '');
      const looksDeduped = /no new|already uploaded|already exists|debit note|duplicate(?! entry)/i.test(cleanMsg);
      const hasError = /deadlock|duplicate entry|econn|etimedout|timed?\s?out|socket|econnreset|epipe|enotfound|eai_again|exception|failed/i.test(cleanMsg);
      if (looksDeduped && !hasError) {
        return { __skipped: true, detail: msg };
      }
      // TiDB deadlocks / lock-wait timeouts are transient — concurrent
      // imports contend on the same product rows. Back off and retry the
      // whole PDF (per-invoice dedupe makes partial progress safe).
      if (/deadlock|lock wait|try restarting transaction|duplicate entry/i.test(String(msg)) && attempt < 5) {
        await sleep(1500 * (attempt + 1) + Math.floor(Math.random() * 1000));
        return uploadPdf({ buffer, filename, docType, storeId, token, attempt: attempt + 1, sourceRef });
      }
      const err = new Error(`HTTP ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return body;
  } catch (err) {
    // Retry network errors / 5xx / 429 a couple of times
    if (attempt < 2 && (err.status >= 500 || err.status === 429 || err.name === 'TimeoutError' || err.name === 'TypeError')) {
      await sleep(2000 * (attempt + 1));
      return uploadPdf({ buffer, filename, docType, storeId, token, attempt: attempt + 1, sourceRef });
    }
    throw err;
  }
};

const processTask = async (setup, task) => {
  await ensureTaskColumns();
  const storeId = setup.store_id;
  const uploadJwt = await uploadTokenFor(setup);
  // Reopen the folder the task's UIDs were counted in — '[Gmail]/All Mail'
  // for new counts, INBOX for tasks counted before that change (mailbox NULL).
  const conn = await imap.connect(setup.gmail_address, setup.gmail_app_password)
    .then((c) => imap.openMailbox(c, task.mailbox || 'INBOX').then(() => c));

  // Retry mode: task.retry_ids holds ONLY the messages being retried. The
  // main message_ids/total_count/processed_count stay untouched — retry
  // progress lives in retry_pos/retry_done/retry_total.
  const retryMode = !!(task.retry_ids && task.retry_ids !== '[]' && task.retry_ids !== 'null');
  let ids = [];
  try { ids = JSON.parse(retryMode ? task.retry_ids : (task.message_ids || '[]')); } catch { ids = []; }
  const total = ids.length;

  await db.execute(
    `UPDATE store_setup_tasks SET status = 'processing', started_at = COALESCE(started_at, NOW()), last_error = NULL WHERE id = ?`,
    [task.id]
  );

  let uploaded = task.uploaded_count || 0;
  let failed = task.failed_count || 0;
  let skipped = task.skipped_count || 0;
  // Retry-run outcome tallies — "out of the retried messages, how many
  // succeeded / failed / stayed skipped". Persisted per flush so the UI can
  // show the result even after the retry completes.
  let retryOk = task.retry_ok || 0;
  let retryBad = task.retry_bad || 0;
  let retrySkip = task.retry_skip || 0;
  const bumpRetry = (kind) => {
    if (!retryMode) return;
    if (kind === 'ok') retryOk++;
    else if (kind === 'bad') retryBad++;
    else retrySkip++;
  };
  let done = retryMode ? (task.retry_done || 0) : (task.processed_count || 0); // completed items — drives the UI %
  const failedIds = new Set(
    (() => { try { return JSON.parse(task.failed_message_ids || '[]'); } catch { return []; } })()
  );
  let lastError = null;
  let sinceFlush = 0;

  // Worker pool per task — 1 message at a time. With 3 tasks concurrent
  // below, exactly ~3 uploads are in flight server-wide (user request:
  // heavier parallelism was melting the instance).
  const CONCURRENCY = 1;
  let cursor = retryMode ? (task.retry_pos || 0) : (task.processed_index || 0);
  let fatalError = null;
  let cancelled = false;

  const flushAbs = async () => {
    if (retryMode) {
      await db.execute(
        `UPDATE store_setup_tasks
         SET retry_pos = ?, retry_done = ?, retry_ok = ?, retry_bad = ?, retry_skip = ?,
             uploaded_count = ?, failed_count = ?, skipped_count = ?, failed_message_ids = ?, last_error = ?
         WHERE id = ?`,
        [cursor, done, retryOk, retryBad, retrySkip, uploaded, failed, skipped, JSON.stringify([...failedIds]), lastError, task.id]
      );
    } else {
      await db.execute(
        `UPDATE store_setup_tasks
         SET processed_index = ?, processed_count = ?, uploaded_count = ?, failed_count = ?, skipped_count = ?, failed_message_ids = ?, last_error = ?
         WHERE id = ?`,
        [cursor, done, uploaded, failed, skipped, JSON.stringify([...failedIds]), lastError, task.id]
      );
    }
    sinceFlush = 0;
  };

  const processOne = async (i) => {
    const messageId = ids[i];
    try {
      {
        const msg = await imap.fetchMessage(conn, messageId);
        if (!msg) throw new Error('IMAP returned empty message');
        const type = classifySubject(msg.subject);
        if (type !== task.doc_type) {
          skipped++;
          bumpRetry('skip');
          await logItem(setup.id, task.id, messageId, null, 'skipped',
            `subject is ${type ? `${type} doc` : 'unrecognized'} — expected ${task.doc_type}`);
        } else if (!(msg.attachments || []).length) {
          skipped++;
          bumpRetry('skip');
          await logItem(setup.id, task.id, messageId, null, 'skipped', 'no PDF attachments in message');
        } else {
          for (const att of msg.attachments || []) {
            if (!att || typeof att !== 'object') continue;
            const attName = att.filename ? String(att.filename) : `${messageId}.pdf`;
            try {
              if (!att.data || att.data.length === 0) {
                skipped++;
                bumpRetry('skip');
                await logItem(setup.id, task.id, messageId, attName, 'skipped', 'empty attachment');
                continue;
              }
              const result = await uploadPdf({
                buffer: att.data,
                filename: attName,
                docType: task.doc_type,
                storeId,
                token: uploadJwt,
                sourceRef: { uid: messageId, messageId: msg.messageId, filename: att.filename },
              });
              if (result?.__skipped) {
                skipped++;
                bumpRetry('skip');
                await logItem(setup.id, task.id, messageId, attName, 'skipped', result.detail || 'already uploaded');
              } else {
                uploaded++;
                bumpRetry('ok');
                await logItem(setup.id, task.id, messageId, attName, 'uploaded');
              }
            } catch (err) {
              failed++;
              bumpRetry('bad');
              failedIds.add(messageId);
              lastError = `${attName}: ${err.message}`.slice(0, 500);
              await logItem(setup.id, task.id, messageId, attName, 'failed', err.message);
              logger.warn(`[setup ${setup.id}] upload fail ${task.doc_type}/${task.year} ${attName}: ${err.message}`);
            }
          }
        }
        return;
      }
    } catch (err) {
      failed++;
      bumpRetry('bad');
      failedIds.add(messageId);
      lastError = `msg ${messageId}: ${err.message}`.slice(0, 500);
      await logItem(setup.id, task.id, messageId, null, 'failed', err.message);
      logger.warn(`[setup ${setup.id}] fetch fail ${task.doc_type}/${task.year} ${messageId}: ${err.message}`);
      if (err?.code === 401 || /auth|login|credentials/i.test(err?.message || '')) {
        fatalError = 'auth';
        return;
      }
    }
  };

  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (!fatalError) {
      if (await isCancelled(setup.id)) { cancelled = true; return; }
      const i = cursor++;
      if (i >= total) return;
      await processOne(i);
      done++;
      await sleep(20);
      if (++sinceFlush >= 5) await flushAbs();
    }
  });
  try {
    await Promise.all(workers);
    await flushAbs();
  } finally {
    if (conn) await imap.end(conn).catch(() => {});
  }

  if (fatalError === 'auth') {
    await db.execute(
      `UPDATE store_setup_tasks SET status = 'failed', finished_at = NOW(), last_error = 'Gmail app password rejected — update it in Store Setup' WHERE id = ?`,
      [task.id]
    );
    await db.execute(`UPDATE store_setups SET status = 'failed', last_error = 'Gmail app password rejected — update it in Store Setup' WHERE id = ?`, [setup.id]);
    return 'failed';
  }
  if (cancelled) {
    await db.execute(`UPDATE store_setup_tasks SET status = 'cancelled', finished_at = NOW() WHERE id = ?`, [task.id]);
    return 'cancelled';
  }

  // Keep retry_done/total/ok/bad/skip after completion — the UI shows the
  // retry outcome ("out of N retried: x ok, y failed, z skipped") until the
  // next retry resets them. retry_ids/pos are the queue — clear those.
  await db.execute(
    `UPDATE store_setup_tasks SET status = 'completed', finished_at = NOW(),
     retry_ids = NULL, retry_pos = 0
     WHERE id = ?`,
    [task.id]
  );
  return 'completed';
};

const runProcessing = async (setupId) => {
  const setup = await getSetup(setupId);
  if (!setup) return;
  await db.execute(`UPDATE store_setups SET status = 'running', last_error = NULL WHERE id = ?`, [setupId]);

  // reset non-completed tasks so cancelled/failed ones resume from checkpoint
  await db.execute(
    `UPDATE store_setup_tasks SET status = 'pending'
     WHERE setup_id = ? AND status IN ('cancelled','failed','pending','counted')`,
    [setupId]
  );

  // 3 tasks at a time × 1 worker each = ~3 concurrent uploads total.
  const TASK_CONCURRENCY = 3;

  // Loop until nothing runnable remains — picks up tasks queued mid-run
  // (e.g. retry-task marking a completed task 'pending' while we work).
  while (true) {
    const tasks = await getTasks(setupId);
    const runnable = [];
    for (const task of tasks) {
      // 'failed' excluded: a task that dies mid-run (e.g. auth) stays failed
      // rather than looping forever.
      if (['completed', 'skipped', 'failed'].includes(task.status)) continue;
      const [fresh] = await db.execute('SELECT * FROM store_setup_tasks WHERE id = ?', [task.id]);
      const t = fresh[0];
      if ((t.total_count || 0) === 0 && !t.retry_ids) {
        await db.execute(`UPDATE store_setup_tasks SET status = 'skipped', finished_at = NOW() WHERE id = ?`, [t.id]);
        continue;
      }
      runnable.push(t);
    }
    if (!runnable.length) break;

    let tIdx = 0;
    await Promise.all(Array.from({ length: Math.min(TASK_CONCURRENCY, runnable.length) }, async () => {
      while (tIdx < runnable.length) {
        if (await isCancelled(setupId)) { await markCancelled(setupId); return; }
        const t = runnable[tIdx++];
        await processTask(setup, t);
        await refreshSetupStatus(setupId).catch(() => {});
      }
    }));
    if (await isCancelled(setupId)) return;
  }

  const s = await getSetup(setupId);
  if (s && !s.cancel_requested) {
    const [rows] = await db.execute(
      `SELECT COUNT(*) total, SUM(status='completed' OR status='skipped') done FROM store_setup_tasks WHERE setup_id = ?`,
      [setupId]
    );
    if (rows[0].done === rows[0].total) {
      await db.execute(`UPDATE store_setups SET status = 'completed' WHERE id = ?`, [setupId]);
    }
  }
};

// ---------- entry points ----------

const startCounting = (setupId) => {
  if (runningSetups.has(`count:${setupId}`)) return;
  runningSetups.add(`count:${setupId}`);
  runCounting(setupId)
    .catch(async (err) => {
      logger.error(`[setup ${setupId}] counting failed:`, err.message);
      await db.execute(`UPDATE store_setups SET status = 'failed', last_error = ? WHERE id = ?`, [err.message, setupId]).catch(() => {});
    })
    .finally(() => runningSetups.delete(`count:${setupId}`));
};

const startProcessing = (setupId) => {
  if (runningSetups.has(`run:${setupId}`)) return;
  runningSetups.add(`run:${setupId}`);
  runProcessing(setupId)
    .catch(async (err) => {
      logger.error(`[setup ${setupId}] processing failed:`, err.message);
      await db.execute(`UPDATE store_setups SET status = 'failed', last_error = ? WHERE id = ?`, [err.message, setupId]).catch(() => {});
    })
    .finally(() => runningSetups.delete(`run:${setupId}`));
};

// On boot: resume anything that was mid-flight when the process died.
const resumeActiveSetups = async () => {
  try {
    const [rows] = await db.execute(
      `SELECT id, status FROM store_setups WHERE status IN ('counting','running')`
    );
    for (const r of rows) {
      logger.info(`[setup] resuming setup ${r.id} (was ${r.status})`);
      if (r.status === 'counting') startCounting(r.id);
      else startProcessing(r.id);
    }
  } catch (err) {
    logger.error('[setup] resume check failed:', err.message);
  }
};

module.exports = {
  startCounting,
  startProcessing,
  resumeActiveSetups,
  classifySubject,
  DOC_TYPES,
  // shared with the ongoing email sync job
  uploadPdf,
  uploadTokenFor,
  SUBJECT_MATCH,
};
