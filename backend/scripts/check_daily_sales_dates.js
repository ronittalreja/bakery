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

async function checkDailySalesDates() {
  try {
    console.log('=== CHECKING DAILY SALES DATE FORMAT ===\n');
    
    // Check sample dates
    const [dates] = await pool.execute(`
      SELECT sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    
    console.log('Sample dates from daily_sales:');
    console.table(dates);
    
    // Check for November dates
    const [novemberDates] = await pool.execute(`
      SELECT sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date LIKE '%-11-%'
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    
    console.log('\nNovember dates:');
    console.table(novemberDates);
    
    // Check the date range
    const [dateRange] = await pool.execute(`
      SELECT MIN(sale_date) as min_date, MAX(sale_date) as max_date, COUNT(*) as total
      FROM tomorrow_ai_daily_sales
    `);
    
    console.log('\nDate range:');
    console.table(dateRange);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkDailySalesDates();
