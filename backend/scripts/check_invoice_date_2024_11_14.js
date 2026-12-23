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

async function checkInvoiceDate20241114() {
  try {
    console.log('=== CHECKING INVOICE DATA FOR 2024-11-14 ===\n');
    
    const date = '2024-11-14';
    
    // Check if there are invoices on this date
    const [invoices] = await pool.execute(`
      SELECT 
        DATE(i.invoice_date) as sale_date,
        COUNT(DISTINCT i.id) as invoice_count,
        SUM(ii.qty) as total_qty
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) = ?
      GROUP BY DATE(i.invoice_date)
    `, [date]);
    
    console.log('Invoices on 2024-11-14:');
    console.table(invoices);
    
    // Check the actual invoice dates in the database
    const [actualDates] = await pool.execute(`
      SELECT 
        DATE(i.invoice_date) as sale_date,
        COUNT(DISTINCT i.id) as invoice_count
      FROM invoices i
      WHERE DATE(i.invoice_date) BETWEEN '2024-11-10' AND '2024-11-16'
      GROUP BY DATE(i.invoice_date)
      ORDER BY sale_date
    `);
    
    console.log('\nInvoice dates around 2024-11-14:');
    console.table(actualDates);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoiceDate20241114();
