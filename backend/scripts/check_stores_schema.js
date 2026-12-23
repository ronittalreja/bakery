const mysql = require('mysql2/promise');

async function checkStoresTable() {
  let connection;
  try {
    console.log('=== CHECKING STORES TABLE SCHEMA ===\n');

    connection = await mysql.createConnection({
      host: 'mysql-monginis-monginis.b.aivencloud.com',
      user: 'avnadmin',
      password: process.env.AIVEN_MONGINIS_DB_PASSWORD,
      database: 'defaultdb',
      port: 25841,
      ssl: {
        rejectUnauthorized: false
      }
    });

    console.log('✓ Connected to deployed database\n');

    // Check stores table structure
    const [columns] = await connection.execute(
      'DESCRIBE stores'
    );
    console.log('=== STORES TABLE COLUMNS ===');
    console.log(columns);

    // Check if status column exists and its values
    const [statusCheck] = await connection.execute(
      "SHOW COLUMNS FROM stores LIKE 'status'"
    );
    console.log('\n=== STATUS COLUMN ===');
    console.log(statusCheck);

    await connection.end();
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    if (connection) await connection.end();
    process.exit(1);
  }
}

checkStoresTable();
