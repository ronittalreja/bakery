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

async function checkInvoiceItemsTable() {
  try {
    console.log('=== CHECKING INVOICE_ITEMS TABLE STRUCTURE ===\n');
    
    const [columns] = await pool.execute('DESCRIBE invoice_items');
    console.log('invoice_items table columns:');
    console.table(columns);
    
    // Check for store_id column
    const hasStoreId = columns.some(col => col.Field === 'store_id');
    console.log(`\nHas store_id column: ${hasStoreId}`);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoiceItemsTable();
