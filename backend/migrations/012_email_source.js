// 012 - Email-source tracking on document tables.
// When a PDF is ingested from a store's mailbox (IMAP app-password flow),
// we store enough to re-fetch the original attachment later — this is the
// backup path for Cloudinary's 7-day lifecycle. Columns stay NULL for
// manually uploaded files (no email source exists for those).
const db = require('../config/database');

const TABLES = ['invoices', 'credit_notes', 'ros_receipts'];
const COLUMNS = [
  ['source', "VARCHAR(20) NULL"],
  ['imap_uid', "VARCHAR(64) NULL"],
  ['imap_message_id', "VARCHAR(255) NULL"],
  ['imap_filename', "VARCHAR(255) NULL"],
];

async function up() {
  for (const table of TABLES) {
    for (const [col, def] of COLUMNS) {
      try {
        await db.execute(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${def}`);
        console.log(`[migrations] ${table}.${col} added`);
      } catch (e) {
        if (e.code !== 'ER_DUP_FIELDNAME') throw e;
      }
    }
  }
  console.log('[migrations] 012_email_source complete');
}

module.exports = { name: 'email_source', up };
