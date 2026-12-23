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

async function checkDailySalesNovember() {
  try {
    console.log('=== CHECKING DAILY SALES FOR NOVEMBER ===\n');
    
    // Check what dates exist in daily_sales for November 2023-2025
    const [dates] = await pool.execute(`
      SELECT sale_date, COUNT(*) as record_count, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date LIKE '%-11-%'
      GROUP BY sale_date
      ORDER BY sale_date DESC
      LIMIT 30
    `);
    
    console.log('November dates in daily_sales:');
    console.table(dates);
    
    // Check specific dates around November 14
    console.log('\n=== CHECKING SPECIFIC DATES ===');
    
    for (const year of [2023, 2024, 2025]) {
      console.log(`\nYear ${year}:`);
      
      for (const day of [12, 13, 14]) {
        const date = `${year}-11-${day}`;
        
        const [sales] = await pool.execute(`
          SELECT COUNT(*) as count, SUM(actual_sales) as total
          FROM tomorrow_ai_daily_sales
          WHERE sale_date = ?
        `, [date]);
        
        console.log(`  ${date}: ${sales[0].count} records, total: ${sales[0].total}`);
      }
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkDailySalesNovember();
