const db = require('../config/database');

async function deleteChristmas() {
  try {
    const [result] = await db.execute(
      'DELETE FROM tomorrow_ai_events WHERE event_name LIKE ? OR event_name LIKE ?',
      ['%Christmas%', '%christmas%']
    );
    console.log(`Deleted ${result.affectedRows} Christmas events`);
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

deleteChristmas();
