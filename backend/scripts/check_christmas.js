const db = require('../config/database');

async function checkChristmas() {
  try {
    const [rows] = await db.execute(
      'SELECT * FROM tomorrow_ai_events WHERE event_name LIKE ? OR event_name LIKE ?',
      ['%Christmas%', '%christmas%']
    );
    console.log('Christmas events:', rows);
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

checkChristmas();
