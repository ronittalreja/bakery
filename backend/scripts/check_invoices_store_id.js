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

async function checkInvoicesStoreId() {
  try {
    console.log('=== CHECKING INVOICES TABLE store_id ===\n');
    
    // Check if invoices has store_id column
    const [columns] = await pool.execute('DESCRIBE invoices');
    const hasStoreId = columns.some(col => col.Field === 'store_id');
    console.log(`invoices has store_id column: ${hasStoreId}`);
    
    if (hasStoreId) {
      // Check sample invoices
      const [invoices] = await pool.execute('SELECT id, invoice_number, store_id FROM invoices LIMIT 10');
      console.log('\nSample invoices:');
      console.table(invoices);
      
      // Count invoices by store_id
      const [counts] = await pool.execute('SELECT store_id, COUNT(*) as count FROM invoices GROUP BY store_id');
      console.log('\nInvoice count by store_id:');
      console.table(counts);
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoicesStoreId();
