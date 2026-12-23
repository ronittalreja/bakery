const logger = require('../utils/logger').createLogger('birthdayReminderJob');
// Birthday/Anniversary Reminder Job
// Runs daily at 09:00 IST:
//   - event_date = tomorrow -> "one day before" reminder
//   - event_date = today & never reminded -> day-of reminder
// reminder_sent_at on birthday_customers prevents double-sends.

const cron = require('node-cron');
const { processBirthdayReminders } = require('../controllers/birthdayController');

const IST = 'Asia/Kolkata';

function start() {
  cron.schedule('0 9 * * *', async () => {
    try {
      await processBirthdayReminders();
    } catch (e) {
      logger.error('[birthday-reminder] job failed:', e.message);
    }
  }, { timezone: IST });
  logger.info('[birthday-reminder] scheduled daily at 09:00 IST');
}

module.exports = { start };
