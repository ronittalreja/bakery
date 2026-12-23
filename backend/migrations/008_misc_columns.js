// 008 - Remaining scattered column ensures found during consolidation:
//   invoices.status            (invoiceController lazy ALTER)
//   credit_notes.return_type   (credit-note classification scripts)
//   tomorrow_ai_product_master.mapping_status (older installs)
const db = require('../config/database');

async function addColumn(table, col) {
  try {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col}`);
    console.log(`[migrations] added column ${table}.${col.split(' ')[0]}`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
}

async function up() {
  await addColumn('invoices', `status ENUM('pending','cleared') NOT NULL DEFAULT 'pending'`);
  await addColumn('credit_notes', 'return_type VARCHAR(10) NULL AFTER reason');
  await addColumn('tomorrow_ai_product_master', `mapping_status ENUM('pending','approved','notforuse') DEFAULT 'pending'`);

  console.log('[migrations] 008_misc_columns complete');
}

module.exports = { name: 'misc_columns', up };
