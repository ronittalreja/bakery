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

async function fixDailySalesDates() {
  try {
    console.log('=== FIXING DAILY SALES DATE FORMAT (FAST) ===\n');
    
    // Check current format
    const [before] = await pool.execute(`
      SELECT sale_date
      FROM tomorrow_ai_daily_sales
      LIMIT 5
    `);
    
    console.log('Before fix (sample dates):');
    console.table(before);
    
    // Use MySQL's DATE() function to extract just the date part - SINGLE QUERY
    console.log('\n⏱️  Converting dates using SQL DATE() function...');
    const startTime = Date.now();
    
    const [result] = await pool.execute(`
      UPDATE tomorrow_ai_daily_sales
      SET sale_date = DATE(sale_date)
    `);
    
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`✅ Updated ${result.affectedRows} records in ${elapsed.toFixed(2)}s`);
    
    // Verify
    const [after] = await pool.execute(`
      SELECT sale_date
      FROM tomorrow_ai_daily_sales
      LIMIT 5
    `);
    
    console.log('\nAfter fix (sample dates):');
    console.table(after);
    
    // Check November dates
    const [novemberDates] = await pool.execute(`
      SELECT sale_date, COUNT(*) as count
      FROM tomorrow_ai_daily_sales
      WHERE sale_date LIKE '%-11-%'
      GROUP BY sale_date
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    
    console.log('\nNovember dates after fix:');
    console.table(novemberDates);
    
    console.log('\n✅ DATE FORMAT FIX COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixDailySalesDates();
