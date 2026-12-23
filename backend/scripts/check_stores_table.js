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

async function checkStoresTable() {
  try {
    console.log('=== CHECKING STORES TABLE STRUCTURE ===\n');
    
    const [columns] = await pool.execute('DESCRIBE stores');
    console.log('Stores table columns:');
    console.table(columns);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkStoresTable();
