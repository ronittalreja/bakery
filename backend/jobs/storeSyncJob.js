const logger = require('../utils/logger').createLogger('storeSyncJob');
// Hourly store email sync — replaces reliance on the flaky GitHub Actions
// cron. Runs syncAllStores() in-process, then emails a per-store run summary
// (via Gmail SMTP, when EMAIL_* env vars are configured).
//
// The GitHub Action (store-email-sync.yml) stays as a backstop/wake-up call —
// syncAllStores is guarded per-store against overlapping runs.

const cron = require('node-cron');
const db = require('../config/database');
const mailer = require('../utils/mailer');
const sync = require('./storeEmailSync');

const IST = 'Asia/Kolkata';

const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Per-file outcomes logged to store_upload_log during this run, grouped
// per store with invoice/crdr/ros + status breakdown.
async function runUploadsSince(sinceDate) {
  const [rows] = await db.execute(
    `SELECT l.store_id, l.doc_type, l.status,
            st.store_code, st.store_name
     FROM store_upload_log l
     LEFT JOIN stores st ON st.id = l.store_id
     WHERE l.uploaded_at >= ?
     ORDER BY st.store_code, l.doc_type`,
    [sinceDate]
  );
  const byStore = new Map();
  for (const r of rows) {
    if (!byStore.has(r.store_id)) {
      byStore.set(r.store_id, {
        store_id: r.store_id,
        store_code: r.store_code,
        store_name: r.store_name,
        uploaded: 0, duplicate: 0, failed: 0,
        inv: 0, crdr: 0, ros: 0,
      });
    }
    const s = byStore.get(r.store_id);
    if (r.status === 'uploaded') s.uploaded++;
    else if (r.status === 'duplicate') s.duplicate++;
    else if (r.status === 'failed') s.failed++;
    if (r.doc_type === 'invoice') s.inv++;
    else if (r.doc_type === 'crdr') s.crdr++;
    else if (r.doc_type === 'ros') s.ros++;
  }
  return [...byStore.values()];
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

  const perStore = await runUploadsSince(startedAt).catch((e) => {
    logger.warn('[store-sync] upload log query failed:', e.message);
    return [];
  });

  const totals = perStore.reduce(
    (t, s) => ({
      uploaded: t.uploaded + s.uploaded,
      duplicate: t.duplicate + s.duplicate,
      failed: t.failed + s.failed,
      inv: t.inv + s.inv, crdr: t.crdr + s.crdr, ros: t.ros + s.ros,
    }),
    { uploaded: 0, duplicate: 0, failed: 0, inv: 0, crdr: 0, ros: 0 }
  );
  const runErrors = (results || []).filter((r) => r.error);

  logger.info(`[store-sync] run complete: ${totals.uploaded} uploaded, ${totals.duplicate} dup, ${totals.failed} failed, ${runErrors.length} store errors`);

  // Email only when there's something to report (uploads, failures, or a
  // store-level error). Silent runs stay silent.
  const hasActivity = totals.uploaded > 0 || totals.failed > 0 || runErrors.length > 0;
  if (!mailer.isConfigured() || !hasActivity) return;

  const timeStr = startedAt.toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit' });
  const subject =
    `Store sync ${timeStr} IST — ${totals.uploaded} uploaded` +
    (totals.failed ? `, ${totals.failed} FAILED` : '') +
    (runErrors.length ? `, ${runErrors.length} store error(s)` : '');

  let html = `<h2>Store email sync — ${startedAt.toLocaleString('en-IN', { timeZone: IST })}</h2>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse">
<tr><th>Store</th><th>Uploaded</th><th>Inv</th><th>CRDR</th><th>ROS</th><th>Dup</th><th>Failed</th></tr>`;
  for (const s of perStore.sort((a, b) => (b.uploaded + b.failed) - (a.uploaded + a.failed))) {
    html += `<tr><td>${escapeHtml(s.store_name || s.store_code)} (${escapeHtml(s.store_code)})</td>
<td><b>${s.uploaded}</b></td><td>${s.inv}</td><td>${s.crdr}</td><td>${s.ros}</td>
<td>${s.duplicate}</td><td>${s.failed ? `<b style="color:red">${s.failed}</b>` : 0}</td></tr>`;
  }
  html += `</table>
<p><b>Total this run:</b> ${totals.uploaded} uploaded (${totals.inv} invoices, ${totals.crdr} credit notes, ${totals.ros} ROS), ${totals.duplicate} duplicates, ${totals.failed} failed</p>`;

  if (runErrors.length) {
    html += `<h3>Store errors</h3><ul>`;
    for (const r of runErrors) {
      const sid = r.storeId;
      const match = perStore.find((s) => s.store_id === sid);
      const name = match ? `${match.store_name || match.store_code} (${match.store_code})` : labelFor(r);
      html += `<li><b>${escapeHtml(name)}</b>: ${escapeHtml(r.error)}</li>`;
    }
    html += `</ul>`;
  }

  const text =
    `Store email sync ${startedAt.toLocaleString('en-IN', { timeZone: IST })}\n` +
    perStore.map((s) =>
      `${s.store_name || s.store_code} (${s.store_code}): ${s.uploaded} uploaded ` +
      `(${s.inv} inv, ${s.crdr} crdr, ${s.ros} ros), ${s.duplicate} dup, ${s.failed} failed`
    ).join('\n') +
    `\n\nTotal: ${totals.uploaded} uploaded (${totals.inv} inv, ${totals.crdr} crdr, ${totals.ros} ros), ${totals.duplicate} dup, ${totals.failed} failed` +
    (runErrors.length ? `\n\nErrors:\n${runErrors.map((r) => `- store ${r.storeId}: ${r.error}`).join('\n')}` : '');

  await mailer.sendMail({ subject, text, html });
  logger.info('[store-sync] run summary email sent');
}

function start() {
  // Hourly at :10 IST — spreads load vs the :24/:54 GitHub Action backstop.
  cron.schedule('10 * * * *', () => {
    runAndReport().catch((e) => logger.error('[store-sync] run failed:', e.message));
  }, { timezone: IST });
  logger.info('[store-sync] scheduled hourly at :10 IST');
}

module.exports = { start, runAndReport };
