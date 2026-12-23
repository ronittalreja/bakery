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

async function verifyDateFix() {
  try {
    console.log('=== VERIFYING DATE FIX ===\n');
    
    // Test the exact query that the forecast uses
    const eventDate = '2023-11-14';
    const startDate = '2023-11-13';
    
    console.log(`Testing query for Children's Day 2023`);
    console.log(`Date range: ${startDate} to ${eventDate}`);
    
    const [sales] = await pool.execute(`
      SELECT ml_group_id, sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN ? AND ?
      ORDER BY sale_date DESC
      LIMIT 10
    `, [startDate, eventDate]);
    
    console.log('\nSales records found:');
    console.table(sales);
    
    // Check total
    const [total] = await pool.execute(`
      SELECT COUNT(*) as count, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN ? AND ?
    `, [startDate, eventDate]);
    
    console.log(`\nTotal records: ${total[0].count}, Total sales: ${total[0].total_sales}`);
    
    // Check specific ML groups
    const [mlGroups] = await pool.execute(`
      SELECT ml_group_id, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN ? AND ?
      GROUP BY ml_group_id
      ORDER BY total_sales DESC
      LIMIT 5
    `, [startDate, eventDate]);
    
    console.log('\nTop ML groups by sales:');
    console.table(mlGroups);
    
    console.log('\n✅ Date fix verification complete');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

verifyDateFix();
