const mysql = require('mysql2/promise');

// DEPLOYED DATABASE CREDENTIALS
const pool = mysql.createPool({
  host: 'mysql-monginis-monginis.b.aivencloud.com',
  user: 'avnadmin',
  password: process.env.AIVEN_MONGINIS_DB_PASSWORD,
  database: 'defaultdb',
  port: 25841,
  ssl: {
    rejectUnauthorized: false
  }
});

async function fixEventsCorrectDates() {
  try {
    console.log('=== FIXING EVENTS TO CORRECT DATES ===\n');
    
    // Fix Children's Day - should be November 14
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2023-11-14'
      WHERE event_name = 'Children Day' AND year = 2023
    `);
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2024-11-14'
      WHERE event_name = 'Children Day' AND year = 2024
    `);
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2025-11-14'
      WHERE event_name = 'Children Day' AND year = 2025
    `);
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2026-11-14'
      WHERE event_name = 'Children Day' AND year = 2026
    `);
    console.log('✅ Fixed Children\'s Day dates');
    
    // Fix New Year - should be January 1
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2024-01-01'
      WHERE event_name = 'New Year' AND year = 2024
    `);
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2025-01-01'
      WHERE event_name = 'New Year' AND year = 2025
    `);
    await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = '2026-01-01'
      WHERE event_name = 'New Year' AND year = 2026
    `);
    console.log('✅ Fixed New Year dates');
    
    // Verify
    const [events] = await pool.execute(`
      SELECT event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name IN ('Children Day', 'New Year')
      ORDER BY event_name, year
    `);
    
    console.log('\nEvents after fix:');
    console.table(events);
    
    console.log('\n✅ ALL EVENTS FIXED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixEventsCorrectDates();
