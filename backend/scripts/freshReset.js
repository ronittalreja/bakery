// FRESH reset — clears invoice / credit-note / ROS-receipt data for a store.
// Keeps: products, product grouping, users, stores, tomorrow_ai_* tables.
//
// Usage: node scripts/freshReset.js [store_id]
//   default store_id = 1 (R3309). Pass e.g. `node scripts/freshReset.js 1`
//   Add `--yes` to skip the confirmation prompt.
//
// Deletes (children before parents):
//   invoice_items, invoices, credit_notes,
//   ros_receipt_cleared_items, ros_receipts, stock_batches,
//   sale_items, sales (POS - batch links are rebuilt anyway),
//   tomorrow_ai_daily_sales (derived - resynced after upload)
// All scoped to store_id.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../config/database');
const readline = require('readline');

const storeId = parseInt(process.argv[2] || process.env.STORE_ID || '1', 10);
const skipConfirm = process.argv.includes('--yes') || process.env.FRESH_YES === '1';

// [table, sql, params] — sale_items has no store_id, scoped via its parent sale
const TABLES = [
  ['invoice_items', 'DELETE FROM invoice_items WHERE store_id = ?', [storeId]],
  ['invoices', 'DELETE FROM invoices WHERE store_id = ?', [storeId]],
  ['credit_notes', 'DELETE FROM credit_notes WHERE store_id = ?', [storeId]],
  ['ros_receipt_cleared_items', 'DELETE FROM ros_receipt_cleared_items WHERE store_id = ?', [storeId]],
  ['ros_receipts', 'DELETE FROM ros_receipts WHERE store_id = ?', [storeId]],
  ['stock_batches', 'DELETE FROM stock_batches WHERE store_id = ?', [storeId]],
  ['sale_items', 'DELETE si FROM sale_items si JOIN sales s ON si.sale_id = s.id WHERE s.store_id = ?', [storeId]],
  ['sales', 'DELETE FROM sales WHERE store_id = ?', [storeId]],
  ['tomorrow_ai_daily_sales', 'DELETE FROM tomorrow_ai_daily_sales WHERE store_id = ?', [storeId]],
];

async function confirm() {
  if (skipConfirm) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`\n!! This will DELETE all invoice/CN/ROS data for store_id=${storeId}. Type "yes" to continue: `, (ans) => {
      rl.close();
      resolve(ans.trim().toLowerCase() === 'yes');
    });
  });
}

async function main() {
  console.log('FRESH RESET');
  console.log(`store_id = ${storeId}`);
  console.log('Tables to clear:');
  for (const [t] of TABLES) console.log(`  - ${t} (store_id=${storeId})`);
  console.log('Keeping: products, users, stores, tomorrow_ai product master/aliases/events\n');

  if (!(await confirm())) {
    console.log('Aborted.');
    process.exit(0);
  }

  const conn = await db.getConnection();
  try {
    await conn.execute('SET FOREIGN_KEY_CHECKS = 0');
    for (const [table, sql, params] of TABLES) {
      const [r] = await conn.execute(sql, params);
      console.log(`  ${table}: deleted ${r.affectedRows} rows`);
    }
    await conn.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('\nDone. Products and grouping untouched.');
  } catch (e) {
    await conn.execute('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
    console.error('Reset failed:', e);
    process.exitCode = 1;
  } finally {
    conn.release();
    process.exit();
  }
}

main();
