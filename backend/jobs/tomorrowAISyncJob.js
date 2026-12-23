const logger = require('../utils/logger').createLogger('tomorrowAISyncJob');
// Tomorrow AI auto-sync job
// Keeps tomorrow_ai_daily_sales fresh without manual "Data Sync" clicks:
//   - 23:55 IST  -> syncs TODAY for every active store (captures the full day)
//   - 00:30 IST  -> syncs YESTERDAY for every active store (catches late invoices)
// Sync is idempotent (INSERT ... ON DUPLICATE KEY UPDATE), safe to re-run.

const cron = require('node-cron');
const db = require('../config/database');
const { syncStoreSalesForDate } = require('../controllers/tomorrowAIController');
const { istToday, addDays: addDaysIST } = require('../utils/businessDates');

const IST = 'Asia/Kolkata';

async function syncAllStores(syncDate) {
  try {
    const [stores] = await db.execute(
      "SELECT id, store_code FROM stores WHERE status = 'active'"
    );
    logger.info(`[tomorrow-ai-sync] syncing ${syncDate} for ${stores.length} store(s)`);

    for (const store of stores) {
      try {
        const result = await syncStoreSalesForDate(store.id, syncDate);
        logger.info(
          `[tomorrow-ai-sync] store ${store.store_code} (${store.id}): ${result.recordsProcessed} records`
        );
      } catch (e) {
        logger.error(`[tomorrow-ai-sync] store ${store.store_code} (${store.id}) failed:`, e.message);
      }
    }
  } catch (e) {
    logger.error('[tomorrow-ai-sync] job failed:', e.message);
  }
}

function start() {
  cron.schedule('55 23 * * *', () => syncAllStores(istToday()), { timezone: IST });
  cron.schedule('30 0 * * *', () => syncAllStores(addDaysIST(istToday(), -1)), { timezone: IST });
  logger.info('[tomorrow-ai-sync] scheduled daily 23:55 IST (today) + 00:30 IST (yesterday)');
}

module.exports = { start, syncAllStores };
