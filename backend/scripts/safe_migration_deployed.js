const mysql = require('mysql2/promise');

async function safeMigration() {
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

    // Helper function to add column if it doesn't exist
    const addColumnIfNotExists = async (table, column, definition) => {
      try {
        const [columns] = await connection.execute(
          `SELECT COLUMN_NAME FROM information_schema.COLUMNS 
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
          [table, column]
        );
        
        if (columns.length === 0) {
          console.log(`Adding ${column} to ${table}...`);
          await connection.execute(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
          console.log(`✓ Added ${column} to ${table}`);
        } else {
          console.log(`- ${column} already exists in ${table}, skipping`);
        }
      } catch (error) {
        console.error(`Error adding ${column} to ${table}:`, error.message);
      }
    };

    // Helper function to add index if it doesn't exist
    const addIndexIfNotExists = async (table, indexName, indexDefinition) => {
      try {
        const [indexes] = await connection.execute(
          `SELECT INDEX_NAME FROM information_schema.STATISTICS 
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
          [table, indexName]
        );
        
        if (indexes.length === 0) {
          console.log(`Adding index ${indexName} to ${table}...`);
          await connection.execute(`ALTER TABLE ${table} ADD INDEX ${indexDefinition}`);
          console.log(`✓ Added index ${indexName} to ${table}`);
        } else {
          console.log(`- Index ${indexName} already exists in ${table}, skipping`);
        }
      } catch (error) {
        console.error(`Error adding index ${indexName} to ${table}:`, error.message);
      }
    };

    // Create stores table if not exists
    console.log('\n=== Creating stores table ===');
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS stores (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_code VARCHAR(50) UNIQUE NOT NULL,
        store_name VARCHAR(255) NOT NULL,
        address TEXT,
        city VARCHAR(100),
        state VARCHAR(100),
        pincode VARCHAR(10),
        contact_person VARCHAR(255),
        contact_phone VARCHAR(20),
        contact_email VARCHAR(255),
        area_manager_id INT,
        regional_manager_id INT,
        status ENUM('active', 'inactive') DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_store_code (store_code),
        INDEX idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Stores table ready');

    // Add store_id and role to users
    console.log('\n=== Adding store_id to users ===');
    await addColumnIfNotExists('users', 'store_id', 'INT NULL AFTER id');
    await addColumnIfNotExists('users', 'role', "ENUM('store_manager', 'area_manager', 'regional_manager', 'super_admin') DEFAULT 'store_manager' AFTER username");
    await addIndexIfNotExists('users', 'idx_store_id', 'idx_store_id (store_id)');
    await addIndexIfNotExists('users', 'idx_role', 'idx_role (role)');

    // Add store_id to products
    console.log('\n=== Adding store_id to products ===');
    await addColumnIfNotExists('products', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('products', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to credit_notes
    console.log('\n=== Adding store_id to credit_notes ===');
    await addColumnIfNotExists('credit_notes', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('credit_notes', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to returns
    console.log('\n=== Adding store_id to returns ===');
    await addColumnIfNotExists('returns', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('returns', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to invoices
    console.log('\n=== Adding store_id to invoices ===');
    await addColumnIfNotExists('invoices', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('invoices', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to stock_batches
    console.log('\n=== Adding store_id to stock_batches ===');
    await addColumnIfNotExists('stock_batches', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('stock_batches', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to sales (if table exists)
    console.log('\n=== Adding store_id to sales ===');
    try {
      await addColumnIfNotExists('sales', 'store_id', 'INT NULL AFTER id');
      await addIndexIfNotExists('sales', 'idx_store_id', 'idx_store_id (store_id)');
    } catch (error) {
      console.log('- Sales table may not exist, skipping');
    }

    // Add store_id to expenses
    console.log('\n=== Adding store_id to expenses ===');
    await addColumnIfNotExists('expenses', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('expenses', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to tomorrow_ai tables
    console.log('\n=== Adding store_id to tomorrow_ai tables ===');
    await addColumnIfNotExists('tomorrow_ai_daily_sales', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('tomorrow_ai_daily_sales', 'idx_store_id', 'idx_store_id (store_id)');
    
    await addColumnIfNotExists('tomorrow_ai_predictions', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('tomorrow_ai_predictions', 'idx_store_id', 'idx_store_id (store_id)');
    
    await addColumnIfNotExists('tomorrow_ai_events', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('tomorrow_ai_events', 'idx_store_id', 'idx_store_id (store_id)');
    
    await addColumnIfNotExists('tomorrow_ai_product_master', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('tomorrow_ai_product_master', 'idx_store_id', 'idx_store_id (store_id)');

    // Add store_id to ros_receipts
    console.log('\n=== Adding store_id to ros_receipts ===');
    await addColumnIfNotExists('ros_receipts', 'store_id', 'INT NULL AFTER id');
    await addIndexIfNotExists('ros_receipts', 'idx_store_id', 'idx_store_id (store_id)');

    // Insert initial store
    console.log('\n=== Inserting initial stores ===');
    await connection.execute(`
      INSERT INTO stores (store_code, store_name, city, status)
      VALUES ('R3309', 'R3309 Bakery', 'Mumbai', 'active')
      ON DUPLICATE KEY UPDATE id = id
    `);
    console.log('✓ Initial store inserted');

    // Update existing data with store_id = 1
    console.log('\n=== Updating existing data with store_id = 1 ===');
    const tablesToUpdate = ['users', 'products', 'credit_notes', 'returns', 'invoices', 'stock_batches', 'expenses', 'ros_receipts', 'tomorrow_ai_daily_sales', 'tomorrow_ai_predictions', 'tomorrow_ai_events', 'tomorrow_ai_product_master'];
    
    for (const table of tablesToUpdate) {
      try {
        const [result] = await connection.execute(`UPDATE ${table} SET store_id = 1 WHERE store_id IS NULL`);
        if (result.affectedRows > 0) {
          console.log(`✓ Updated ${result.affectedRows} records in ${table}`);
        }
      } catch (error) {
        console.log(`- ${table} may not exist or error: ${error.message}`);
      }
    }

    // Update sales table separately
    try {
      const [result] = await connection.execute(`UPDATE sales SET store_id = 1 WHERE store_id IS NULL`);
      if (result.affectedRows > 0) {
        console.log(`✓ Updated ${result.affectedRows} records in sales`);
      }
    } catch (error) {
      console.log(`- sales table error: ${error.message}`);
    }

    console.log('\n✓ Safe migration completed successfully');

  } catch (error) {
    console.error('Error running safe migration:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

safeMigration()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
