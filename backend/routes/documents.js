// File: backend/routes/documents.js
// Re-fetch an ingested document's PDF from the store's mailbox (IMAP,
// app-password auth only — no OAuth). This is the backup path for
// Cloudinary's 7-day lifecycle: rows ingested from email carry
// imap_uid / imap_message_id / imap_filename set at upload time.
//
//   GET /api/documents/:type/:id/file
//     type: invoices | credit-notes | ros-receipts
//   → 200 application/pdf (inline, for iframe popup)
//   → 404 { code: 'source_unavailable' } when no email source exists
const express = require('express');
const db = require('../config/database');
const imap = require('../utils/imapClient');
const logger = require('../utils/logger').createLogger('documents');

const router = express.Router();

const TABLES = {
  'invoices': 'invoices',
  'credit-notes': 'credit_notes',
  'ros-receipts': 'ros_receipts',
};

const sourceUnavailable = (res) =>
  res.status(404).json({ success: false, code: 'source_unavailable', error: 'Source unavailable' });

// Pick the attachment that matches the stored filename; fall back to the
// first PDF in the message (single-PDF messages are the common case).
const pickAttachment = (attachments, wantedNames) => {
  if (!attachments?.length) return null;
  const wanted = (wantedNames || []).filter(Boolean).map((n) => String(n).toLowerCase());
  if (wanted.length) {
    const hit = attachments.find((a) => wanted.includes(String(a.filename || '').toLowerCase()));
    if (hit) return hit;
  }
  return attachments[0] || null;
};

const fetchAttachmentFromMailbox = async (setup, row) => {
  const conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
  const wantedNames = [row.imap_filename, row.file_name, row.original_name];
  try {
    // Stored UIDs are folder-scoped: docs ingested before the All-Mail
    // switch carry INBOX UIDs, newer ones carry '[Gmail]/All Mail' UIDs.
    // Try each folder — INBOX first since most rows predate the change.
    for (const boxName of ['INBOX', imap.GMAIL_ALL_MAIL]) {
      try {
        await imap.openMailbox(conn, boxName);
      } catch {
        continue; // folder not exposed on this account
      }

      // Primary: stored IMAP UID (fast, exact)
      if (row.imap_uid) {
        try {
          const msg = await imap.fetchMessage(conn, row.imap_uid);
          const att = pickAttachment(msg.attachments, wantedNames);
          if (att) return { att, subject: msg.subject };
        } catch (e) {
          logger.debug(`uid ${row.imap_uid} fetch failed in ${boxName}, trying Message-ID: ${e.message}`);
        }
      }

      // Fallback: RFC Message-ID header search (survives UID changes)
      if (row.imap_message_id) {
        const uid = await imap.findUidByMessageId(conn, row.imap_message_id);
        if (uid) {
          const msg = await imap.fetchMessage(conn, uid);
          const att = pickAttachment(msg.attachments, wantedNames);
          if (att) return { att, subject: msg.subject };
        }
      }
    }
    return null;
  } finally {
    await imap.end(conn);
  }
};

router.get('/:type/:id/file', async (req, res) => {
  const table = TABLES[req.params.type];
  const id = parseInt(req.params.id, 10);
  if (!table || !Number.isFinite(id)) {
    return res.status(400).json({ success: false, error: 'Invalid document type or id' });
  }

  try {
    const role = req.user.mappedRole || req.user.role;
    const isAdmin = role === 'super_admin';
    const storeFilter = isAdmin ? '' : ' AND store_id = ?';
    const params = isAdmin ? [id] : [id, req.user.store_id];

    // invoices has no file_name/original_name columns — only the other two do
    const nameCols = table === 'invoices' ? '' : ', file_name, original_name';
    const [rows] = await db.execute(
      `SELECT id, store_id, source, imap_uid, imap_message_id, imap_filename${nameCols}
       FROM ${table} WHERE id = ?${storeFilter}`,
      params
    );
    const row = rows[0];
    if (!row) return res.status(404).json({ success: false, error: 'Document not found' });

    // Only email-ingested docs have a mailbox source to recover from
    if (!row.imap_uid && !row.imap_message_id) return sourceUnavailable(res);

    const [setups] = await db.execute(
      `SELECT gmail_address, gmail_app_password FROM store_setups
       WHERE store_id = ? AND gmail_app_password IS NOT NULL LIMIT 1`,
      [row.store_id]
    );
    const setup = setups[0];
    if (!setup?.gmail_address || !setup?.gmail_app_password) return sourceUnavailable(res);

    const found = await fetchAttachmentFromMailbox(setup, row);
    if (!found?.att?.data?.length) return sourceUnavailable(res);

    const filename = found.att.filename || row.imap_filename || row.file_name || 'document.pdf';
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${String(filename).replace(/"/g, '')}"`,
      'Cache-Control': 'private, max-age=300',
    });
    return res.send(found.att.data);
  } catch (e) {
    logger.error(`document file fetch failed (${req.params.type}/${req.params.id}):`, e.message);
    return res.status(502).json({ success: false, error: 'Failed to fetch document from mailbox' });
  }
});

module.exports = router;
