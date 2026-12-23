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

async function fixEventsDeleteReinsert() {
  try {
    console.log('=== FIXING EVENTS BY DELETE AND REINSERT ===\n');
    
    // Get all events
    const [allEvents] = await pool.execute(`
      SELECT * FROM tomorrow_ai_events
      ORDER BY event_name, year
    `);
    
    console.log(`Found ${allEvents.length} events`);
    
    // Delete all events
    await pool.execute(`DELETE FROM tomorrow_ai_events`);
    console.log('Deleted all events');
    
    // Re-insert with correct dates
    for (const event of allEvents) {
      let correctDate;
      
      // Set correct dates based on event name
      if (event.event_name === 'Children Day') {
        correctDate = `${event.year}-11-14`;
      } else if (event.event_name === 'New Year') {
        correctDate = `${event.year}-01-01`;
      } else {
        // For other events, keep the date as is but convert to proper format
        const dateObj = new Date(event.event_date);
        correctDate = dateObj.toISOString().split('T')[0];
      }
      
      await pool.execute(`
        INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [event.event_name, event.event_type, correctDate, event.year, event.description, event.status || 'approved']);
      
      console.log(`Re-inserted: ${event.event_name} ${event.year} -> ${correctDate}`);
    }
    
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

fixEventsDeleteReinsert();
