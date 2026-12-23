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

async function checkChildrensDayEventDate() {
  try {
    console.log('=== CHECKING CHILDREN\'S DAY EVENT DATE ===\n');
    
    // Get Children's Day events
    const [events] = await pool.execute(`
      SELECT id, event_name, event_date, year, CAST(event_date AS CHAR) as event_date_str
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day'
      ORDER BY year
    `);
    
    console.log('Children Day events in database:');
    console.table(events);
    
    // Check what the forecast query would look for
    console.log('\n=== WHAT THE FORECAST QUERY LOOKS FOR ===');
    
    for (const event of events) {
      const eventDate = new Date(event.event_date);
      const startDate = new Date(eventDate);
      startDate.setDate(startDate.getDate() - 1);
      
      console.log(`\nYear ${event.year}:`);
      console.log(`  Event date in DB: ${event.event_date_str}`);
      console.log(`  Event date (JS): ${eventDate.toISOString().split('T')[0]}`);
      console.log(`  Start date (JS): ${startDate.toISOString().split('T')[0]}`);
      
      // Check if sales exist for this range
      const [sales] = await pool.execute(`
        SELECT COUNT(*) as count, SUM(actual_sales) as total
        FROM tomorrow_ai_daily_sales
        WHERE sale_date BETWEEN ? AND ?
      `, [startDate.toISOString().split('T')[0], eventDate.toISOString().split('T')[0]]);
      
      console.log(`  Sales found: ${sales[0].count} records, total: ${sales[0].total}`);
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkChildrensDayEventDate();
