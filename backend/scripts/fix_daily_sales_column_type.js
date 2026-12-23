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

async function fixDailySalesColumnType() {
  try {
    console.log('=== CHANGING SALE_DATE COLUMN TO DATE TYPE ===\n');
    
    // Check current structure
    const [structure] = await pool.execute(`
      DESCRIBE tomorrow_ai_daily_sales
    `);
    
    console.log('Current table structure:');
    console.table(structure);
    
    // Change column type from DATETIME to DATE
    console.log('\n⏱️  Changing sale_date column type from DATETIME to DATE...');
    const startTime = Date.now();
    
    await pool.execute(`
      ALTER TABLE tomorrow_ai_daily_sales
      MODIFY COLUMN sale_date DATE
    `);
    
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`✅ Column type changed in ${elapsed.toFixed(2)}s`);
    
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
    
    console.log('\n✅ COLUMN TYPE CHANGE COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixDailySalesColumnType();
