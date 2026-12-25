const logger = require('../utils/logger').createLogger('uploadDigestJob');
// Daily upload digest — emails a per-store summary of the day's email-sync
// uploads (store_email_sync_daily) plus any store errors, at 23:55 IST.
// Only sends when EMAIL_USER/EMAIL_PASS/EMAIL_RECIPIENTS are configured.

const cron = require('node-cron');
const db = require('../config/database');
const mailer = require('../utils/mailer');

const IST = 'Asia/Kolkata';

const istDay = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
};

async function buildDigest(day) {
  // Per-store day stats from the sync rollup table
  const [rows] = await db.execute(
    `SELECT d.store_id, d.emails, d.uploaded, d.inv, d.crdr, d.ros,
            st.store_code, st.store_name,
            ses.status AS sync_status, ses.last_error, ses.last_sync_at
     FROM store_email_sync_daily d
     JOIN stores st ON st.id = d.store_id
     LEFT JOIN store_email_sync ses ON ses.store_id = d.store_id
     WHERE d.day = ?
     ORDER BY d.uploaded DESC, st.store_code`,
    [day]
  );

  // Stores that synced today but uploaded nothing won't appear in the daily
  // table — surface their errors anyway so failures aren't silent.
  const [errored] = await db.execute(
    `SELECT ses.store_id, ses.status, ses.last_error, ses.last_sync_at,
            st.store_code, st.store_name
     FROM store_email_sync ses
     JOIN stores st ON st.id = ses.store_id
     WHERE ses.last_error IS NOT NULL
       AND ses.last_error != ''
       AND DATE(ses.last_sync_at) = ?
       AND ses.store_id NOT IN (SELECT store_id FROM store_email_sync_daily WHERE day = ?)`,
    [day, day]
  ).catch(() => [[]]);

  const totals = rows.reduce(
    (t, r) => ({
      emails: t.emails + (r.emails || 0),
      uploaded: t.uploaded + (r.uploaded || 0),
      inv: t.inv + (r.inv || 0),
      crdr: t.crdr + (r.crdr || 0),
      ros: t.ros + (r.ros || 0),
    }),
    { emails: 0, uploaded: 0, inv: 0, crdr: 0, ros: 0 }
  );

  return { rows, errored, totals };
}

const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendDigest() {
  if (!mailer.isConfigured()) return;
  const day = istDay(0);
  const { rows, errored, totals } = await buildDigest(day);

  const subject = `Upload digest ${day} — ${totals.uploaded} files from ${rows.length} store(s)`;

  let html = `<h2>Daily upload digest — ${day} (IST)</h2>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse">
<tr><th>Store</th><th>Emails</th><th>Uploaded</th><th>Invoices</th><th>Credit notes</th><th>ROS</th><th>Status</th></tr>`;
  for (const r of rows) {
    html += `<tr><td>${escapeHtml(r.store_name || r.store_code)} (${escapeHtml(r.store_code)})</td>
<td>${r.emails || 0}</td><td><b>${r.uploaded || 0}</b></td>
<td>${r.inv || 0}</td><td>${r.crdr || 0}</td><td>${r.ros || 0}</td>
<td>${escapeHtml(r.sync_status || '-')}</td></tr>`;
  }
  html += `</table>
<p><b>Total:</b> ${totals.emails} emails scanned · <b>${totals.uploaded} files uploaded</b>
(${totals.inv} invoices, ${totals.crdr} credit notes, ${totals.ros} ROS receipts)</p>`;

  const problems = [...rows.filter((r) => r.last_error), ...errored];
  if (problems.length) {
    html += `<h3>Errors</h3><ul>`;
    for (const p of problems) {
      html += `<li><b>${escapeHtml(p.store_name || p.store_code)} (${escapeHtml(p.store_code)})</b>: ${escapeHtml(p.last_error)}</li>`;
    }
    html += `</ul>`;
  }
  if (!rows.length) html += `<p>No uploads recorded today.</p>`;

  const text =
    `Daily upload digest ${day} (IST)\n` +
    rows.map((r) =>
      `${r.store_name || r.store_code} (${r.store_code}): ${r.emails || 0} emails, ${r.uploaded || 0} uploaded ` +
      `(${r.inv || 0} inv, ${r.crdr || 0} crdr, ${r.ros || 0} ros)${r.last_error ? ` — ERROR: ${r.last_error}` : ''}`
    ).join('\n') +
    `\n\nTotal: ${totals.emails} emails, ${totals.uploaded} uploaded (${totals.inv} inv, ${totals.crdr} crdr, ${totals.ros} ros)` +
    (problems.length ? `\n\nErrors:\n${problems.map((p) => `- ${p.store_name || p.store_code}: ${p.last_error}`).join('\n')}` : '');

  await mailer.sendMail({ subject, text, html });
  logger.info(`[digest] sent for ${day}: ${totals.uploaded} uploads across ${rows.length} stores`);
}

function start() {
  cron.schedule('55 23 * * *', () => {
    sendDigest().catch((e) => logger.error('[digest] failed:', e.message));
  }, { timezone: IST });
  logger.info('[digest] scheduled daily 23:55 IST');
}

module.exports = { start, sendDigest };
