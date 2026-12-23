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

async function fixDailySalesDataFormat() {
  try {
    console.log('=== FIXING DAILY SALES DATA VALUES TO DATE FORMAT ===\n');
    
    // Check current format
    const [before] = await pool.execute(`
      SELECT sale_date, CAST(sale_date AS CHAR) as sale_date_str
      FROM tomorrow_ai_daily_sales
      LIMIT 5
    `);
    
    console.log('Before fix (sample dates):');
    console.table(before);
    
    // Update all records to extract just the date part using STR_TO_DATE
    console.log('\n⏱️  Converting date values to YYYY-MM-DD format...');
    const startTime = Date.now();
    
    const [result] = await pool.execute(`
      UPDATE tomorrow_ai_daily_sales
      SET sale_date = STR_TO_DATE(sale_date, '%Y-%m-%dT%H:%i:%s.%fZ')
    `);
    
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`✅ Updated ${result.affectedRows} records in ${elapsed.toFixed(2)}s`);
    
    // Verify
    const [after] = await pool.execute(`
      SELECT sale_date, CAST(sale_date AS CHAR) as sale_date_str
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
    
    console.log('\n✅ DATA FORMAT FIX COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixDailySalesDataFormat();
