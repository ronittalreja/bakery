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

async function fixStoresStatus() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING STORES STATUS COLUMN ===\n');

    // Check current status column
    const [columns] = await connection.execute('DESCRIBE stores');
    const statusColumn = columns.find(col => col.Field === 'status');
    
    if (statusColumn) {
      console.log('Current status column:', statusColumn);
      
      // If the column exists but has wrong type, recreate it
      if (!statusColumn.Type.includes('enum')) {
        console.log('Status column is not ENUM, fixing...');
        await connection.execute('ALTER TABLE stores DROP COLUMN status');
        await connection.execute(`
          ALTER TABLE stores 
          ADD COLUMN status ENUM('active', 'inactive') DEFAULT 'active' AFTER regional_manager_id
        `);
        await connection.execute('CREATE INDEX idx_status ON stores(status)');
        console.log('✓ Fixed status column to ENUM');
      } else {
        console.log('Status column is already ENUM');
      }
    } else {
      console.log('Status column does not exist, adding it...');
      await connection.execute(`
        ALTER TABLE stores 
        ADD COLUMN status ENUM('active', 'inactive') DEFAULT 'active' AFTER regional_manager_id
      `);
      await connection.execute('CREATE INDEX idx_status ON stores(status)');
      console.log('✓ Added status column');
    }

    // Update all stores to have status 'active'
    const [result] = await connection.execute('UPDATE stores SET status = "active" WHERE status IS NULL');
    console.log(`✓ Updated ${result.affectedRows} stores to active status`);

    await connection.commit();
    
    // Verify
    const [finalColumns] = await connection.execute('DESCRIBE stores');
    const finalStatus = finalColumns.find(col => col.Field === 'status');
    console.log('\nFinal status column:', finalStatus);
    
    console.log('\n✅ STORES STATUS COLUMN FIXED');
    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

fixStoresStatus();
