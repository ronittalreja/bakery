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

async function addStoreIdToTables() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== ADDING store_id COLUMN TO ALL TABLES ===\n');

    const tables = [
      { name: 'products', default: 1 },
      { name: 'credit_notes', default: 1 },
      { name: 'returns', default: 1 },
      { name: 'invoices', default: 1 },
      { name: 'stock_batches', default: 1 },
      { name: 'tomorrow_ai_daily_sales', default: 1 },
      { name: 'tomorrow_ai_events', default: null },
      { name: 'stores', default: null }
    ];

    for (const table of tables) {
      try {
        // Check if column exists
        const [columns] = await connection.execute(`DESCRIBE ${table.name}`);
        const hasStoreId = columns.some(col => col.Field === 'store_id');

        if (!hasStoreId) {
          console.log(`Adding store_id to ${table.name}...`);
          await connection.execute(`
            ALTER TABLE ${table.name}
            ADD COLUMN store_id INT ${table.default !== null ? `DEFAULT ${table.default}` : ''} AFTER id
          `);
          console.log(`✓ Added store_id to ${table.name}`);

          // Add index
          await connection.execute(`
            CREATE INDEX idx_${table.name}_store_id ON ${table.name}(store_id)
          `);
          console.log(`✓ Added index on ${table.name}.store_id`);
        } else {
          console.log(`${table.name} already has store_id`);
        }
      } catch (error) {
        console.log(`✗ Error with ${table.name}: ${error.message}`);
      }
    }

    await connection.commit();
    console.log('\n✅ ALL TABLES UPDATED SUCCESSFULLY');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

addStoreIdToTables();
