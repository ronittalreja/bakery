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

async function fixEventsTableDateColumn() {
  try {
    console.log('=== FIXING EVENTS TABLE EVENT_DATE COLUMN ===\n');
    
    // Check current structure
    const [structure] = await pool.execute(`
      DESCRIBE tomorrow_ai_events
    `);
    
    console.log('Current table structure:');
    console.table(structure);
    
    // Change column type from DATETIME to DATE
    console.log('\n⏱️  Changing event_date column type from DATETIME to DATE...');
    const startTime = Date.now();
    
    await pool.execute(`
      ALTER TABLE tomorrow_ai_events
      MODIFY COLUMN event_date DATE
    `);
    
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`✅ Column type changed in ${elapsed.toFixed(2)}s`);
    
    // Verify
    const [after] = await pool.execute(`
      SELECT event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day'
      ORDER BY year
    `);
    
    console.log('\nChildren Day events after fix:');
    console.table(after);
    
    console.log('\n✅ EVENTS TABLE COLUMN TYPE FIX COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixEventsTableDateColumn();
