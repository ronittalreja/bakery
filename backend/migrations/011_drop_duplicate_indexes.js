// 011 - Drop redundant duplicate indexes on prod.
// Every drop below is provably redundant:
//   - exact duplicates: two indexes on the identical column list
//   - prefix-covered: a composite/unique index already serves the lookup
// Dropping an index never loses data; it only removes write/storage overhead.
// try/catch keeps this safe on DBs that never had the duplicate.
const db = require('../config/database');

const DROPS = [
  // exact duplicates (keep the other index on the same column)
  ['credit_notes', 'idx_credit_notes_store_id'],
  ['invoice_items', 'invoice_id'],
  ['invoices', 'idx_invoices_store_id'],
  ['products', 'idx_products_store_id'],
  ['returns', 'idx_returns_store_id'],
  ['stock_batches', 'idx_stock_batches_store_id'],
  ['tomorrow_ai_daily_sales', 'idx_tomorrow_ai_daily_sales_store_id'],
  ['tomorrow_ai_events', 'idx_tomorrow_ai_events_store_id'],
  ['tomorrow_ai_events_backup_20261210', 'idx_tomorrow_ai_events_store_id'],
  // prefix-covered / unique-covered
  ['products', 'idx_products_item_code'],   // item_code UNIQUE covers it
  ['stores', 'idx_store_code'],             // store_code UNIQUE covers it
  ['stock_batches', 'product_id'],          // idx_batches_product_expiry covers leftmost
  ['sale_items', 'idx_sale_items_batch'],   // idx_sale_items_batch_item covers leftmost
];

async function up() {
  for (const [table, index] of DROPS) {
    try {
      await db.execute(`ALTER TABLE \`${table}\` DROP INDEX \`${index}\``);
      console.log(`[migrations] dropped ${table}.${index}`);
    } catch (e) {
      // Missing index/table = already clean, skip silently. Anything else
      // (e.g. FK constraint) should fail the migration so it retries.
      if (e.code !== 'ER_CANT_DROP_FIELD_OR_KEY' && e.code !== 'ER_BAD_TABLE_ERROR') {
        throw e;
      }
    }
  }
  console.log('[migrations] 011_drop_duplicate_indexes complete');
}

module.exports = { name: 'drop_duplicate_indexes', up };
