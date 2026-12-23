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

async function addStoreIdToInvoiceItems() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== ADDING store_id TO invoice_items TABLE ===\n');

    // Check if column exists
    const [columns] = await connection.execute('DESCRIBE invoice_items');
    const hasStoreId = columns.some(col => col.Field === 'store_id');

    if (!hasStoreId) {
      console.log('Adding store_id column to invoice_items...');
      await connection.execute('ALTER TABLE invoice_items ADD COLUMN store_id INT NULL AFTER invoice_id');
      await connection.execute('ALTER TABLE invoice_items ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added store_id column');
    } else {
      console.log('store_id column already exists');
    }

    // Update invoice_items to inherit store_id from invoices
    console.log('\nUpdating invoice_items with store_id from invoices...');
    const [result] = await connection.execute(`
      UPDATE invoice_items ii
      INNER JOIN invoices i ON ii.invoice_id = i.id
      SET ii.store_id = i.store_id
      WHERE ii.store_id IS NULL
    `);
    console.log(`✓ Updated ${result.affectedRows} invoice_items records`);

    await connection.commit();
    
    // Verify
    const [finalColumns] = await connection.execute('DESCRIBE invoice_items');
    const finalHasStoreId = finalColumns.some(col => col.Field === 'store_id');
    console.log(`\nFinal invoice_items has store_id: ${finalHasStoreId}`);
    
    console.log('\n✅ STORE_ID ADDED TO invoice_items TABLE');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

addStoreIdToInvoiceItems();
