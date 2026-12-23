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

async function fixStoresTableStructure() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING STORES TABLE STRUCTURE ===\n');

    // Check if stores table has store_id column (it shouldn't)
    const [columns] = await connection.execute('DESCRIBE stores');
    const hasStoreId = columns.some(col => col.Field === 'store_id');
    
    if (hasStoreId) {
      console.log('⚠ stores table has store_id column (should not have it)');
      console.log('Removing store_id column from stores table...');
      
      // Try to drop index first (if exists)
      try {
        await connection.execute('ALTER TABLE stores DROP INDEX idx_store_id');
        console.log('✓ Dropped idx_store_id index');
      } catch (err) {
        console.log('ℹ️ Index idx_store_id does not exist or already dropped');
      }
      
      // Drop the column
      await connection.execute('ALTER TABLE stores DROP COLUMN store_id');
      console.log('✓ Removed store_id column from stores table');
    } else {
      console.log('✓ stores table does not have store_id column (correct)');
    }

    // Verify status column is correct
    const statusColumn = columns.find(col => col.Field === 'status');
    if (statusColumn) {
      console.log('Status column:', statusColumn.Type);
    }

    await connection.commit();
    
    // Verify final structure
    const [finalColumns] = await connection.execute('DESCRIBE stores');
    console.log('\nFinal stores table structure:');
    console.table(finalColumns);
    
    console.log('\n✅ STORES TABLE STRUCTURE FIXED');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

fixStoresTableStructure();
