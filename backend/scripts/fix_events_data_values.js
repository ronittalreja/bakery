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

async function fixEventsDataValues() {
  try {
    console.log('=== FIXING EVENTS TABLE DATA VALUES ===\n');
    
    // Update all event dates to proper DATE format
    console.log('⏱️  Converting event_date values to DATE format...');
    const startTime = Date.now();
    
    const [result] = await pool.execute(`
      UPDATE tomorrow_ai_events
      SET event_date = STR_TO_DATE(event_date, '%Y-%m-%dT%H:%i:%s.%fZ')
    `);
    
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`✅ Updated ${result.affectedRows} records in ${elapsed.toFixed(2)}s`);
    
    // Verify
    const [after] = await pool.execute(`
      SELECT event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day'
      ORDER BY year
    `);
    
    console.log('\nChildren Day events after fix:');
    console.table(after);
    
    // Check a few other events
    const [otherEvents] = await pool.execute(`
      SELECT event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name IN ('New Year', 'Dussehra')
      ORDER BY event_name, year
      LIMIT 10
    `);
    
    console.log('\nOther events after fix:');
    console.table(otherEvents);
    
    console.log('\n✅ EVENTS DATA VALUES FIX COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixEventsDataValues();
