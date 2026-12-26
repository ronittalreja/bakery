// Rebuild tomorrow_ai_daily_sales on TiDB after ml_group_id serialization.
// For every store: wipes its daily_sales rows, then re-runs the bulk
// historical sync which maps invoice items -> CURRENT ml_group_id
// (product_master via aliases/name). Pending '0' products are excluded.
//
// Usage: node scripts/rebuildDailySales.js [storeId]

require('dotenv').config();
const db = require('../config/database');
const { bulkHistoricalSyncForStore } = require('../controllers/tomorrowAIController');

async function main() {
  const onlyStore = process.argv[2] ? Number(process.argv[2]) : null;

  const [stores] = await db.execute(
    `SELECT DISTINCT store_id FROM tomorrow_ai_daily_sales
     ${onlyStore ? 'WHERE store_id = ?' : ''}`,
    onlyStore ? [onlyStore] : []
  );
  console.log(`Rebuilding daily_sales for ${stores.length} store(s)...`);

  // Orphaned rows with NULL store_id (written by retired dailySyncJob) - drop them
  const [nullRows] = await db.execute(
    'SELECT COUNT(*) c FROM tomorrow_ai_daily_sales WHERE store_id IS NULL'
  );
  if (nullRows[0].c > 0) {
    await db.execute('DELETE FROM tomorrow_ai_daily_sales WHERE store_id IS NULL');
    console.log(`Deleted ${nullRows[0].c} orphaned NULL-store rows`);
  }

  for (const { store_id } of stores) {
    const [del] = await db.execute(
      'DELETE FROM tomorrow_ai_daily_sales WHERE store_id = ?', [store_id]);
    console.log(`store ${store_id}: deleted ${del.affectedRows} rows, resyncing...`);
    const stats = await bulkHistoricalSyncForStore(store_id);
    console.log(`store ${store_id}: done ->`, stats);
  }

  const [check] = await db.execute(
    `SELECT ml_group_id, COUNT(*) c FROM tomorrow_ai_daily_sales
     GROUP BY ml_group_id ORDER BY c DESC LIMIT 10`);
  console.log('Top groups now:', check.map(r => `${r.ml_group_id}:${r.c}`).join(' '));
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
