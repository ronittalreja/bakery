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

async function checkAllTablesStoreId() {
  try {
    console.log('=== CHECKING ALL TABLES FOR store_id COLUMN ===\n');
    
    const tables = [
      'expenses',
      'returns',
      'decorations',
      'tomorrow_ai_daily_sales',
      'tomorrow_ai_events',
      'ros_receipts'
    ];
    
    for (const table of tables) {
      try {
        const [columns] = await pool.execute(`DESCRIBE ${table}`);
        const hasStoreId = columns.some(col => col.Field === 'store_id');
        console.log(`${table.padEnd(30)}: ${hasStoreId ? '✓ has store_id' : '✗ missing store_id'}`);
      } catch (error) {
        console.log(`${table.padEnd(30)}: ✗ table not found or error`);
      }
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkAllTablesStoreId();
