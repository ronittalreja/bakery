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

async function verifyEventsDateFix() {
  try {
    console.log('=== VERIFYING EVENTS DATE FIX ===\n');
    
    // Check Children's Day 2023
    const [event] = await pool.execute(`
      SELECT event_date, event_date = '2023-11-14' as is_correct
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day' AND year = 2023
    `);
    
    console.log('Children Day 2023:');
    console.log(`  event_date: ${event[0].event_date}`);
    console.log(`  Is correct (2023-11-14): ${event[0].is_correct}`);
    
    // Test the forecast query
    const eventDate = '2023-11-14';
    const startDate = '2023-11-13';
    
    console.log(`\nTesting forecast query for Children Day 2023:`);
    console.log(`  Date range: ${startDate} to ${eventDate}`);
    
    const [sales] = await pool.execute(`
      SELECT COUNT(*) as count, SUM(actual_sales) as total
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN ? AND ?
    `, [startDate, eventDate]);
    
    console.log(`  Sales found: ${sales[0].count} records, total: ${sales[0].total}`);
    
    // Check all Children's Day events
    const [childrensDay] = await pool.execute(`
      SELECT year, event_date, event_date = CONCAT(year, '-11-14') as is_correct
      FROM tomorrow_ai_events
      WHERE event_name = 'Children Day'
      ORDER BY year
    `);
    
    console.log('\nAll Children Day events:');
    console.table(childrensDay);
    
    console.log('\n✅ VERIFICATION COMPLETE');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

verifyEventsDateFix();
