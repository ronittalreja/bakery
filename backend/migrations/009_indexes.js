// 009 - Hot-path index verification pass.
// Most requested indexes already exist (added by 001_core_tables or
// historically). This migration is self-healing: it ensures each one is
// present, and adds the two composite indexes that were still missing.
// products.item_code uniqueness is only enforced when zero duplicates
// exist — never risks failing on dirty data.
const db = require('../config/database');

async function ensureIndex(table, indexName, columns) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName]
  );
  if (!rows[0].cnt) {
    await db.execute(`ALTER TABLE ${table} ADD INDEX ${indexName} (${columns})`);
    console.log(`[migrations] added index ${table}.${indexName}`);
  }
}

async function hasUniqueOn(table, column) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND NON_UNIQUE = 0`,
    [table, column]
  );
  return rows[0].cnt > 0;
}

async function up() {
  // Requested indexes — all verified present on prod, ensured everywhere
  await ensureIndex('invoice_items', 'idx_invoice_items_invoice', 'invoice_id');
  await ensureIndex('invoices', 'idx_invoices_store_date', 'store_id, invoice_date');
  await ensureIndex('credit_notes', 'idx_credit_notes_store_date', 'store_id, date');
  await ensureIndex('sales', 'idx_sales_store_date', 'store_id, sale_date');
  await ensureIndex('returns', 'idx_returns_store_date', 'store_id, return_date');
  await ensureIndex('sale_items', 'idx_sale_items_batch', 'batch_id');
  await ensureIndex('products', 'idx_products_item_code', 'item_code');

  // Missing composites — the actual gaps found on prod
  await ensureIndex('stock_batches', 'idx_batches_product_expiry', 'product_id, expiry_date');
  await ensureIndex('sale_items', 'idx_sale_items_batch_item', 'batch_id, item_id');

  // products.item_code UNIQUE — prod already has it; fresh DBs get it too,
  // but ONLY if no duplicate item_codes exist (multi-store shared DBs can
  // legitimately have the same supplier code per store... actually prod
  // enforces global uniqueness, so dupes would already be impossible).
  if (!(await hasUniqueOn('products', 'item_code'))) {
    const [dupes] = await db.execute(
      `SELECT item_code, COUNT(*) c FROM products GROUP BY item_code HAVING c > 1 LIMIT 1`
    );
    if (dupes.length === 0) {
      await db.execute(`ALTER TABLE products ADD UNIQUE KEY uq_products_item_code (item_code)`);
      console.log('[migrations] added UNIQUE index products.item_code');
    } else {
      console.warn(`[migrations] products.item_code has duplicates (${dupes[0].item_code}) — skipping UNIQUE index`);
    }
  }

  console.log('[migrations] 009_indexes complete');
}

module.exports = { name: 'indexes', up };
