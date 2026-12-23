const mysql = require('mysql2/promise');

// Use deployed database credentials
const pool = mysql.createPool({
  host: 'mysql-3f2e2f5a-ronittalreja.a.aivencloud.com',
  user: 'avnadmin',
  password: process.env.AIVEN_DB_PASSWORD,
  database: 'defaultdb',
  port: 23456,
  ssl: {
    rejectUnauthorized: false
  }
});

async function checkDeployedDB() {
  try {
    console.log('Checking deployed database...\n');
    
    // Check events
    const [events] = await pool.execute(`
      SELECT event_name, event_date, year, is_fixed_date 
      FROM tomorrow_ai_events 
      WHERE event_date >= '2026-10-01'
      ORDER BY event_date ASC
      LIMIT 10
    `);
    console.log('Upcoming events in deployed DB:');
    console.table(events);
    
    // Check daily sales
    const [salesCount] = await pool.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`\nTotal daily sales records: ${salesCount[0].total}`);
    
    if (salesCount[0].total > 0) {
      const [dateRange] = await pool.execute('SELECT MIN(sale_date) as min_date, MAX(sale_date) as max_date FROM tomorrow_ai_daily_sales');
      console.log(`Date range: ${dateRange[0].min_date} to ${dateRange[0].max_date}`);
      
      const [christmasSales] = await pool.execute(`
        SELECT sale_date, ml_group_id, actual_sales 
        FROM tomorrow_ai_daily_sales 
        WHERE sale_date BETWEEN '2024-12-24' AND '2024-12-25'
        LIMIT 10
      `);
      console.log('\nChristmas 2024 sales sample:');
      console.table(christmasSales);
    }
    
    // Check product master
    const [products] = await pool.execute(`
      SELECT COUNT(*) as total, 
             SUM(CASE WHEN mapping_status = 'approved' THEN 1 ELSE 0 END) as approved,
             SUM(CASE WHEN mapping_status = 'pending' THEN 1 ELSE 0 END) as pending
      FROM tomorrow_ai_product_master
    `);
    console.log('\nProduct master stats:');
    console.table(products);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkDeployedDB();
