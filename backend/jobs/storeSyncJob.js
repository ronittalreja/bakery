const logger = require('../utils/logger').createLogger('store-sync');
// Hourly store email sync — replaces reliance on the flaky GitHub Actions
// cron. Runs syncAllStores() in-process, then emails a per-store run summary
// (via Gmail SMTP, when EMAIL_* env vars are configured).
//
// The GitHub Action (store-email-sync.yml) stays as a backstop/wake-up call —
// syncAllStores is guarded per-store against overlapping runs.
//
// NOTE on Render free tier: the service sleeps ~15 min after the last inbound
// request. GH Actions ping /sync-now at :24 and :54, so the process is awake
// roughly :24-:39 and :54-:09 — the '10 * * * *' cron below lands right in the
// sleep gap and is routinely missed. The upload-report email therefore ALSO
// fires from the /sync-now and /sync-store endpoints (see storeSetupController)
// via sendUploadEmail(), so every real sync run notifies regardless of cron.

const cron = require('node-cron');
const db = require('../config/database');
const mailer = require('../utils/mailer');
const sync = require('./storeEmailSync');
const { istDateString } = require('../utils/businessDates');

const IST = 'Asia/Kolkata';

const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Doc dates are IST wall-clock — never toISOString (UTC date can be a day
// behind for midnight-IST datetimes).
const fmtDay = (v) => {
  if (!v) return '';
  if (v instanceof Date) return istDateString(v) || '';
  const s = String(v);
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
};

// Per-file upload rows since a timestamp, joined back to the document tables
// (via imap_filename / imap_message_id stamped at upload) to recover the
// invoice / credit-note / ROS receipt number and its document date.
async function collectUploadDetails(sinceDate, storeId = null) {
  // uploaded_at is a TIMESTAMP compared in the DB session's UTC domain.
  // Pass an explicit UTC string — a JS Date would be serialized in the
  // node's local TZ by mysql2, shifting the window on non-UTC hosts.
  const sinceLit = sinceDate instanceof Date
    ? sinceDate.toISOString().slice(0, 19).replace('T', ' ')
    : sinceDate;
  const [rows] = await db.execute(
    `SELECT l.id, l.store_id, l.source_store_id, l.doc_type, l.filename, l.status, l.detail, l.uploaded_at,
            st.store_code, st.store_name, ss.store_code AS source_store_code,
            i.invoice_number, i.invoice_date,
            cn.credit_note_number, cn.date AS cn_date, cn.return_date AS cn_return_date,
            rr.receipt_number, rr.receipt_date
     FROM store_upload_log l
     LEFT JOIN stores st ON st.id = l.store_id
     LEFT JOIN stores ss ON ss.id = l.source_store_id
     LEFT JOIN invoices i ON i.store_id = l.store_id AND l.doc_type = 'invoice'
        AND (i.imap_filename = l.filename OR i.imap_message_id = l.message_id)
     LEFT JOIN credit_notes cn ON cn.store_id = l.store_id AND l.doc_type = 'crdr'
        AND (cn.imap_filename = l.filename OR cn.imap_message_id = l.message_id)
     LEFT JOIN ros_receipts rr ON rr.store_id = l.store_id AND l.doc_type = 'ros'
        AND (rr.imap_filename = l.filename OR rr.imap_message_id = l.message_id)
     WHERE l.uploaded_at >= ? ${storeId ? 'AND l.store_id = ?' : ''}
     ORDER BY l.uploaded_at`,
    storeId ? [sinceLit, storeId] : [sinceLit]
  );

  // Joins can fan out when both imap_filename and imap_message_id match —
  // merge duplicates per log id, keeping the first non-null doc fields.
  const byId = new Map();
  for (const r of rows) {
    const prev = byId.get(r.id);
    if (!prev) { byId.set(r.id, r); continue; }
    for (const k of ['invoice_number', 'invoice_date', 'credit_note_number', 'cn_date', 'cn_return_date', 'receipt_number', 'receipt_date']) {
      if (prev[k] == null && r[k] != null) prev[k] = r[k];
    }
  }
  return [...byId.values()];
}

const docLabel = (r) => {
  if (r.doc_type === 'invoice') {
    return r.invoice_number ? `${r.invoice_number} · ${fmtDay(r.invoice_date)}` : null;
  }
  if (r.doc_type === 'crdr') {
    const no = r.credit_note_number;
    const d = r.cn_return_date || r.cn_date;
    return no ? `${no} · ${fmtDay(d)}` : null;
  }
  if (r.doc_type === 'ros') {
    return r.receipt_number ? `${r.receipt_number} · ${fmtDay(r.receipt_date)}` : null;
  }
  return null;
};

const DOC_TAG = { invoice: 'INV', crdr: 'CRDR', ros: 'ROS' };

// Build + send the per-file upload notification. Sends ONLY when at least one
// file was uploaded — zero uploads means no mail. Returns { sent, reason }.
async function sendUploadEmail({ sinceDate, storeId = null, runErrors = [] }) {
  if (!mailer.isConfigured()) {
    logger.warn('[store-sync] mailer not configured — upload report skipped');
    return { sent: false, reason: 'not configured' };
  }

  const rows = await collectUploadDetails(sinceDate, storeId);
  const uploaded = rows.filter((r) => r.status === 'uploaded');
  const failed = rows.filter((r) => r.status === 'failed');
  if (!uploaded.length) {
    return { sent: false, reason: 'no uploads', failed: failed.length };
  }

  // Group by target store, preserving chronological order within each.
  const byStore = new Map();
  for (const r of rows) {
    if (!byStore.has(r.store_id)) {
      byStore.set(r.store_id, {
        store_id: r.store_id,
        store_code: r.store_code,
        store_name: r.store_name,
        files: [],
      });
    }
    byStore.get(r.store_id).files.push(r);
  }

  const timeStr = new Date(sinceDate).toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit' });
  const scope = storeId ? ' (manual run)' : '';
  const subject = `${uploaded.length} file${uploaded.length === 1 ? '' : 's'} uploaded${scope} — ${timeStr} IST`;

  const fileLine = (r) => {
    const tag = DOC_TAG[r.doc_type] || r.doc_type;
    const doc = docLabel(r);
    const name = r.filename ? escapeHtml(String(r.filename).slice(0, 120)) : '(no filename)';
    const detail = doc ? ` — ${escapeHtml(doc)}` : '';
    if (r.status === 'failed') {
      return `&nbsp;&nbsp;✗ [${tag}] ${name}${detail} <i>(${escapeHtml(String(r.detail || 'failed').slice(0, 120))})</i>`;
    }
    if (r.status === 'duplicate') {
      return `&nbsp;&nbsp;• [${tag}] ${name}${detail} <i>(duplicate)</i>`;
    }
    return `&nbsp;&nbsp;✓ [${tag}] ${name}${detail}`;
  };

  let html = `<h2>Store email sync — files uploaded since ${escapeHtml(new Date(sinceDate).toLocaleString('en-IN', { timeZone: IST }))}</h2>`;
  let text = `Store email sync — files uploaded since ${new Date(sinceDate).toLocaleString('en-IN', { timeZone: IST })}\n\n`;

  for (const s of [...byStore.values()].sort((a, b) => (b.files.filter((f) => f.status === 'uploaded').length) - (a.files.filter((f) => f.status === 'uploaded').length))) {
    const ups = s.files.filter((f) => f.status === 'uploaded').length;
    const name = `${s.store_name || s.store_code} (${s.store_code})`;
    html += `<h3>${escapeHtml(name)} — ${ups} uploaded</h3><ul style="margin:4px 0">`;
    text += `${name} — ${ups} uploaded\n`;
    for (const f of s.files) {
      html += `<li>${fileLine(f)}</li>`;
      const tag = DOC_TAG[f.doc_type] || f.doc_type;
      const doc = docLabel(f);
      text += `  [${tag}] ${f.filename || '(no filename)'}${doc ? ` — ${doc}` : ''}${f.status === 'failed' ? ` (FAILED: ${f.detail || ''})` : f.status === 'duplicate' ? ' (duplicate)' : ''}\n`;
    }
    html += `</ul>`;
  }

  html += `<p><b>Total:</b> ${uploaded.length} uploaded, ${failed.length} failed</p>`;
  text += `\nTotal: ${uploaded.length} uploaded, ${failed.length} failed\n`;

  if (runErrors.length) {
    html += `<h3>Store errors</h3><ul>`;
    text += `\nStore errors:\n`;
    for (const r of runErrors) {
      html += `<li><b>store ${r.storeId ?? '?'}</b>: ${escapeHtml(r.error)}</li>`;
      text += `- store ${r.storeId ?? '?'}: ${r.error}\n`;
    }
    html += `</ul>`;
  }

  await mailer.sendMail({ subject, text, html });
  logger.info(`[store-sync] upload report emailed: ${uploaded.length} files, ${byStore.size} store(s)`);
  return { sent: true, uploaded: uploaded.length, stores: byStore.size };
}

async function runAndReport() {
  const startedAt = new Date();
  logger.info('[store-sync] hourly sync starting');

  let results;
  try {
    results = await sync.syncAllStores();
  } catch (e) {
    logger.error('[store-sync] syncAllStores failed:', e.message);
    results = [{ error: e.message }];
  }

  // Resolve store codes so logs/emails show R-codes, not raw ids
  const ids = [...new Set((results || []).map((r) => r.storeId).filter(Boolean))];
  const codeById = new Map();
  if (ids.length) {
    const [stores] = await db.execute(
      `SELECT id, store_code FROM stores WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    ).catch(() => [[]]);
    for (const s of stores) codeById.set(s.id, s.store_code);
  }
  const labelFor = (r) => {
    const code = codeById.get(r.storeId);
    return code ? `${code} (id ${r.storeId})` : `store ${r.storeId ?? '?'}`;
  };
  for (const r of results || []) {
    if (r.error) logger.error(`[store-sync] ${labelFor(r)} failed: ${r.error}`);
    else logger.info(`[store-sync] ${labelFor(r)}: ${JSON.stringify(r)}`);
  }

  const runErrors = (results || []).filter((r) => r.error);
  logger.info(`[store-sync] run complete: ${runErrors.length} store errors`);

  // Per-file upload report — sends only when at least one file uploaded.
  try {
    await sendUploadEmail({ sinceDate: startedAt, runErrors });
  } catch (e) {
    logger.error('[store-sync] upload report failed:', e.message);
  }
}

function start() {
  // Hourly at :10 IST — kept as a backup; on Render free tier this usually
  // lands in the sleep gap, so /sync-now also sends the upload report.
  cron.schedule('10 * * * *', () => {
    runAndReport().catch((e) => logger.error('[store-sync] run failed:', e.message));
  }, { timezone: IST });
  logger.info('[store-sync] scheduled hourly at :10 IST');
}

module.exports = { start, runAndReport, sendUploadEmail, collectUploadDetails };
