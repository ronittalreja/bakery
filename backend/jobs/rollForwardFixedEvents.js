const logger = require('../utils/logger').createLogger('rollForwardFixedEvents');
// Fixed Events Roll-Forward Job
// Every Oct 31 (00:05 IST) creates next year's dates for every fixed event
// and removes fixed events dated beyond next year.

const cron = require('node-cron');
const db = require('../config/database');

const IST = 'Asia/Kolkata';

const istYear = () => parseInt(
  new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric' }).format(new Date()),
  10
);

async function rollForwardFixedEvents() {
  const currentYear = istYear();
  const nextYear = currentYear + 1;

  // Remove fixed events beyond next year
  const [del] = await db.execute(
    'DELETE FROM tomorrow_ai_events WHERE is_fixed_date = 1 AND year > ?',
    [nextYear]
  );
  logger.info(`[fixed-events] removed ${del.affectedRows} fixed event rows beyond ${nextYear}`);

  // All distinct fixed date patterns (name + store + month + day)
  const [rows] = await db.execute(`
    SELECT event_name, store_id, event_type, MONTH(event_date) AS m, DAY(event_date) AS d,
           description, status, year
    FROM tomorrow_ai_events
    WHERE is_fixed_date = 1
    ORDER BY year DESC
  `);

  // Keep the latest year's description/status per pattern
  const patterns = new Map();
  for (const r of rows) {
    const key = `${r.store_id}|${r.event_name}|${r.m}|${r.d}`;
    if (!patterns.has(key)) patterns.set(key, r);
  }

  let inserted = 0;
  for (const p of patterns.values()) {
    const eventDate = `${nextYear}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

    const [exist] = await db.execute(`
      SELECT id FROM tomorrow_ai_events
      WHERE event_name = ? AND store_id = ? AND year = ?
        AND MONTH(event_date) = ? AND DAY(event_date) = ?
      LIMIT 1
    `, [p.event_name, p.store_id, nextYear, p.m, p.d]);
    if (exist.length > 0) continue;

    await db.execute(`
      INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `, [p.event_name, p.event_type, eventDate, nextYear, p.description, p.status || 'approved', p.store_id]);
    inserted++;
  }

  logger.info(`[fixed-events] roll-forward to ${nextYear}: inserted ${inserted} rows`);
}

function start() {
  // Oct 31 at 00:05 IST - create next year's fixed events before Nov planning
  cron.schedule('5 0 31 10 *', async () => {
    try {
      await rollForwardFixedEvents();
    } catch (e) {
      logger.error('[fixed-events] roll-forward failed:', e.message);
    }
  }, { timezone: IST });
  logger.info('[fixed-events] roll-forward scheduled (Oct 31, 00:05 IST)');
}

module.exports = { start, rollForwardFixedEvents };
