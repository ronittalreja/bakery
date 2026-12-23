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

async function addStoreIdToRemainingTables() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== ADDING store_id TO REMAINING TABLES ===\n');

    const tables = [
      'expenses',
      'decorations',
      'ros_receipts'
    ];

    for (const table of tables) {
      try {
        // Check if column exists
        const [columns] = await connection.execute(`DESCRIBE ${table}`);
        const hasStoreId = columns.some(col => col.Field === 'store_id');

        if (!hasStoreId) {
          console.log(`Adding store_id column to ${table}...`);
          await connection.execute(`ALTER TABLE ${table} ADD COLUMN store_id INT NULL`);
          await connection.execute(`ALTER TABLE ${table} ADD INDEX idx_store_id (store_id)`);
          console.log(`✓ Added store_id to ${table}`);
          
          // Update existing records to store_id = 1 (R3309)
          const [result] = await connection.execute(`UPDATE ${table} SET store_id = 1 WHERE store_id IS NULL`);
          console.log(`  Updated ${result.affectedRows} records to store_id = 1`);
        } else {
          console.log(`${table} already has store_id column`);
        }
      } catch (error) {
        console.log(`✗ Error with ${table}: ${error.message}`);
      }
    }

    await connection.commit();
    console.log('\n✅ ALL REMAINING TABLES UPDATED');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

addStoreIdToRemainingTables();
