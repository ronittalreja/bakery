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

async function checkRebuildCoverage() {
  try {
    console.log('=== CHECKING REBUILD COVERAGE ===\n');
    
    // Compare invoice dates vs daily_sales dates for 2024-11
    console.log('Invoice dates in 2024-11:');
    const [invoiceDates] = await pool.execute(`
      SELECT DISTINCT DATE(invoice_date) as sale_date
      FROM invoices
      WHERE DATE(invoice_date) LIKE '2024-11%'
      ORDER BY sale_date
    `);
    console.table(invoiceDates);
    
    console.log('\nDaily sales dates in 2024-11:');
    const [salesDates] = await pool.execute(`
      SELECT DISTINCT sale_date
      FROM tomorrow_ai_daily_sales
      WHERE sale_date LIKE '2024-11%'
      ORDER BY sale_date
    `);
    console.table(salesDates);
    
    // Find missing dates
    console.log('\nDates in invoices but NOT in daily_sales:');
    const invoiceDateSet = new Set(invoiceDates.map(d => d.sale_date.toISOString().split('T')[0]));
    const salesDateSet = new Set(salesDates.map(d => d.sale_date.toISOString().split('T')[0]));
    
    const missingDates = invoiceDates.filter(d => !salesDateSet.has(d.sale_date.toISOString().split('T')[0]));
    console.table(missingDates);
    
    // Check 2024-11-14 specifically
    console.log('\n=== 2024-11-14 SPECIFIC CHECK ===');
    
    const [invoiceItems] = await pool.execute(`
      SELECT ii.item_name, SUM(ii.qty) as qty
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) = '2024-11-14'
      GROUP BY ii.item_name
      ORDER BY qty DESC
      LIMIT 10
    `);
    
    console.log('Invoice items on 2024-11-14:');
    console.table(invoiceItems);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkRebuildCoverage();
