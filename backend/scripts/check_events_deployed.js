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

async function checkEvents() {
  try {
    console.log('=== CHECKING EVENTS TABLE ===\n');
    
    // Get all events
    const [events] = await pool.execute(`
      SELECT * FROM tomorrow_ai_events
      ORDER BY event_date
    `);
    
    console.log(`Total events: ${events.length}`);
    console.table(events);
    
    // Check for specific events
    const [specificEvents] = await pool.execute(`
      SELECT * FROM tomorrow_ai_events
      WHERE event_name LIKE '%Children%' OR event_name LIKE '%New Year%'
    `);
    
    console.log('\nChildren Day / New Year events:');
    console.table(specificEvents);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkEvents();
