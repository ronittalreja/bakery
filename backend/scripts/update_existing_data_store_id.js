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

async function updateExistingDataStoreId() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== UPDATING EXISTING DATA WITH store_id = 1 (R3309) ===\n');

    const tables = [
      'products',
      'credit_notes',
      'returns',
      'invoices',
      'stock_batches',
      'tomorrow_ai_daily_sales',
      'tomorrow_ai_events'
    ];

    for (const table of tables) {
      try {
        // Check if table has store_id column
        const [columns] = await connection.execute(`DESCRIBE ${table}`);
        const hasStoreId = columns.some(col => col.Field === 'store_id');

        if (hasStoreId) {
          // Update records where store_id is NULL to 1
          const [result] = await connection.execute(
            `UPDATE ${table} SET store_id = 1 WHERE store_id IS NULL OR store_id = 0`
          );
          console.log(`✓ Updated ${result.affectedRows} records in ${table}`);
        } else {
          console.log(`${table} does not have store_id column`);
        }
      } catch (error) {
        console.log(`✗ Error updating ${table}: ${error.message}`);
      }
    }

    // Verify stores table has R3309 with id=1
    const [stores] = await connection.execute('SELECT id, store_code FROM stores WHERE store_code = ?', ['R3309']);
    if (stores.length === 0) {
      console.log('\n⚠ R3309 store not found, creating it...');
      await connection.execute(
        'INSERT INTO stores (store_code, store_name, status) VALUES (?, ?, ?)',
        ['R3309', 'R3309 Bakery', 'active']
      );
      console.log('✓ Created R3309 store');
    } else {
      console.log(`\n✓ R3309 store exists with id: ${stores[0].id}`);
    }

    // Update users to have store_id = 1 if NULL
    const [userResult] = await connection.execute(
      'UPDATE users SET store_id = 1 WHERE store_id IS NULL OR store_id = 0'
    );
    console.log(`✓ Updated ${userResult.affectedRows} users with store_id = 1`);

    await connection.commit();
    console.log('\n✅ ALL EXISTING DATA UPDATED WITH store_id = 1');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

updateExistingDataStoreId();
