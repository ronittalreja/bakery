const logger = require('../utils/logger').createLogger('cloudinaryCleanupJob');
// Daily Cloudinary backup cleanup — deletes raw PDF backups older than
// CLOUDINARY_RETENTION_DAYS (default 7) at 23:59 IST.
// Cloudinary is backup-only; uploads continue buffer-only if it fails.

const cron = require('node-cron');
const cleanupCloudinary = require('../scripts/cleanupCloudinary');

const IST = 'Asia/Kolkata';

async function runCleanup() {
  const days = parseInt(process.env.CLOUDINARY_RETENTION_DAYS || '7', 10) || 7;
  logger.info(`[cloudinary-cleanup] starting (retention ${days}d)`);
  const result = await cleanupCloudinary(days);
  if (result.success) {
    logger.info(`[cloudinary-cleanup] done: scanned ${result.totalScanned}, deleted ${result.totalDeleted}, errors ${result.totalErrors}`);
  } else {
    logger.error(`[cloudinary-cleanup] failed: ${result.error}`);
  }
  return result;
}

function start() {
  cron.schedule('59 23 * * *', () => {
    runCleanup().catch((e) => logger.error('[cloudinary-cleanup] crashed:', e.message));
  }, { timezone: IST });
  logger.info('[cloudinary-cleanup] scheduled daily 23:59 IST');
}

module.exports = { start, runCleanup };
