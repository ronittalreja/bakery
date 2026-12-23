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

async function fixChildrensDayEventDates() {
  try {
    console.log('=== FIXING CHILDREN\'S DAY EVENT DATES ===\n');
    
    // Children's Day is November 14 - need to fix the dates
    // Currently they're stored as 2023-11-13T18:30:00.000Z which becomes 2023-11-14 in DATE type
    // But the forecast query is looking for the day before
    
    // Update all Children's Day events to have correct dates
    const years = [2023, 2024, 2025, 2026];
    
    for (const year of years) {
      const correctDate = `${year}-11-14`;
      
      await pool.execute(`
        UPDATE tomorrow_ai_events
        SET event_date = ?
        WHERE event_name = 'Children Day' AND year = ?
      `, [correctDate, year]);
      
      console.log(`Updated Children Day ${year} to: ${correctDate}`);
    }
    
    // Verify
    const [events] = await pool.execute(`
      SELECT id, event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day'
      ORDER BY year
    `);
    
    console.log('\nChildren Day events after fix:');
    console.table(events);
    
    console.log('\n✅ EVENT DATES FIXED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixChildrensDayEventDates();
