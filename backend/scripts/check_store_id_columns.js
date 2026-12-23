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

async function checkStoreIdColumns() {
  try {
    console.log('=== CHECKING WHICH TABLES HAVE store_id COLUMN ===\n');
    
    const tables = [
      'users',
      'products',
      'credit_notes',
      'returns',
      'invoices',
      'stock_batches',
      'tomorrow_ai_daily_sales',
      'tomorrow_ai_events',
      'tomorrow_ai_forecasts',
      'stores'
    ];
    
    for (const table of tables) {
      try {
        const [columns] = await pool.execute(`DESCRIBE ${table}`);
        const hasStoreId = columns.some(col => col.Field === 'store_id');
        console.log(`${table}: ${hasStoreId ? '✓ HAS store_id' : '✗ MISSING store_id'}`);
      } catch (error) {
        console.log(`${table}: ✗ TABLE DOES NOT EXIST`);
      }
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkStoreIdColumns();
