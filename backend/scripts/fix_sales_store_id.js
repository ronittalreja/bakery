const mysql = require('mysql2/promise');

async function fixSalesStoreId() {
  let connection;
  try {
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

    console.log('Connected to deployed database');

    // Check sales table schema
    console.log('\n=== Checking sales table schema ===');
    const [columns] = await connection.execute(
      `SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales'`
    );
    console.log('Sales table columns:');
    columns.forEach(col => {
      console.log(`- ${col.COLUMN_NAME}: ${col.DATA_TYPE}`);
    });

    // Add store_id to sales table
    console.log('\n=== Adding store_id to sales table ===');
    try {
      await connection.execute('ALTER TABLE sales ADD COLUMN store_id INT NULL');
      console.log('✓ Added store_id to sales table');
      
      await connection.execute('ALTER TABLE sales ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added index to sales table');
    } catch (error) {
      if (error.code === 'ER_DUP_FIELDNAME') {
        console.log('- store_id already exists in sales table');
      } else {
        throw error;
      }
    }

    // Update sales data with store_id = 1
    console.log('\n=== Updating sales data with store_id = 1 ===');
    const [result] = await connection.execute('UPDATE sales SET store_id = 1 WHERE store_id IS NULL');
    console.log(`✓ Updated ${result.affectedRows} sales records`);

    // Update other tables with store_id = 1
    console.log('\n=== Updating other tables with store_id = 1 ===');
    const tables = ['credit_notes', 'returns', 'invoices', 'stock_batches', 'products'];
    
    for (const table of tables) {
      const [res] = await connection.execute(`UPDATE ${table} SET store_id = 1 WHERE store_id IS NULL`);
      console.log(`✓ Updated ${res.affectedRows} records in ${table}`);
    }

    console.log('\n✓ All data updated with store_id = 1');

  } catch (error) {
    console.error('Error:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

fixSalesStoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
