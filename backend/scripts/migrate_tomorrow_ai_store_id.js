const mysql = require('mysql2/promise');

async function migrateTomorrowAIStoreId() {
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

    // 1. Add store_id to tomorrow_ai_product_master
    console.log('\n=== Adding store_id to tomorrow_ai_product_master ===');
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_product_master ADD COLUMN store_id INT NOT NULL DEFAULT 1 AFTER active');
      console.log('✓ Added store_id to tomorrow_ai_product_master');
      
      await connection.execute('ALTER TABLE tomorrow_ai_product_master ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added index to tomorrow_ai_product_master');
    } catch (error) {
      if (error.code === 'ER_DUP_FIELDNAME') {
        console.log('- store_id already exists in tomorrow_ai_product_master');
      } else {
        throw error;
      }
    }

    // 2. Add store_id to tomorrow_ai_events
    console.log('\n=== Adding store_id to tomorrow_ai_events ===');
    try {
      // First add is_fixed_date and status columns if they don't exist
      try {
        await connection.execute('ALTER TABLE tomorrow_ai_events ADD COLUMN is_fixed_date BOOLEAN DEFAULT FALSE AFTER description');
        console.log('✓ Added is_fixed_date to tomorrow_ai_events');
      } catch (error) {
        if (error.code !== 'ER_DUP_FIELDNAME') throw error;
      }

      try {
        await connection.execute("ALTER TABLE tomorrow_ai_events ADD COLUMN status ENUM('pending', 'approved', 'rejected') DEFAULT 'pending' AFTER is_fixed_date");
        console.log('✓ Added status to tomorrow_ai_events');
      } catch (error) {
        if (error.code !== 'ER_DUP_FIELDNAME') throw error;
      }

      await connection.execute('ALTER TABLE tomorrow_ai_events ADD COLUMN store_id INT NOT NULL DEFAULT 1 AFTER status');
      console.log('✓ Added store_id to tomorrow_ai_events');
      
      await connection.execute('ALTER TABLE tomorrow_ai_events ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added index to tomorrow_ai_events');
    } catch (error) {
      if (error.code === 'ER_DUP_FIELDNAME') {
        console.log('- store_id already exists in tomorrow_ai_events');
      } else {
        throw error;
      }
    }

    // 3. Update unique constraint on tomorrow_ai_events
    console.log('\n=== Updating unique constraint on tomorrow_ai_events ===');
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_events DROP INDEX unique_event_year');
      console.log('✓ Dropped old unique constraint');
    } catch (error) {
      console.log('- No old unique constraint to drop');
    }
    
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_events ADD UNIQUE KEY unique_event_year (event_name, year, store_id)');
      console.log('✓ Added new unique constraint with store_id');
    } catch (error) {
      console.log('- Unique constraint already exists');
    }

    // 4. Add store_id to tomorrow_ai_daily_sales
    console.log('\n=== Adding store_id to tomorrow_ai_daily_sales ===');
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_daily_sales ADD COLUMN store_id INT NOT NULL DEFAULT 1 AFTER is_shop_open');
      console.log('✓ Added store_id to tomorrow_ai_daily_sales');
      
      await connection.execute('ALTER TABLE tomorrow_ai_daily_sales ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added index to tomorrow_ai_daily_sales');
    } catch (error) {
      if (error.code === 'ER_DUP_FIELDNAME') {
        console.log('- store_id already exists in tomorrow_ai_daily_sales');
      } else {
        throw error;
      }
    }

    // 5. Update unique constraint on tomorrow_ai_daily_sales
    console.log('\n=== Updating unique constraint on tomorrow_ai_daily_sales ===');
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_daily_sales DROP INDEX unique_date_group');
      console.log('✓ Dropped old unique constraint');
    } catch (error) {
      console.log('- No old unique constraint to drop');
    }
    
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_daily_sales ADD UNIQUE KEY unique_date_group (sale_date, ml_group_id, store_id)');
      console.log('✓ Added new unique constraint with store_id');
    } catch (error) {
      console.log('- Unique constraint already exists');
    }

    // 6. Add store_id to tomorrow_ai_predictions
    console.log('\n=== Adding store_id to tomorrow_ai_predictions ===');
    try {
      await connection.execute('ALTER TABLE tomorrow_ai_predictions ADD COLUMN store_id INT NOT NULL DEFAULT 1 AFTER actual_sales');
      console.log('✓ Added store_id to tomorrow_ai_predictions');
      
      await connection.execute('ALTER TABLE tomorrow_ai_predictions ADD INDEX idx_store_id (store_id)');
      console.log('✓ Added index to tomorrow_ai_predictions');
    } catch (error) {
      if (error.code === 'ER_DUP_FIELDNAME') {
        console.log('- store_id already exists in tomorrow_ai_predictions');
      } else {
        throw error;
      }
    }

    // 7. Update existing data with store_id = 1
    console.log('\n=== Updating existing data with store_id = 1 ===');
    
    const tables = ['tomorrow_ai_product_master', 'tomorrow_ai_events', 'tomorrow_ai_daily_sales', 'tomorrow_ai_predictions'];
    
    for (const table of tables) {
      const [res] = await connection.execute(`UPDATE ${table} SET store_id = 1 WHERE store_id IS NULL OR store_id = 0`);
      console.log(`✓ Updated ${res.affectedRows} records in ${table}`);
    }

    console.log('\n✓ Tomorrow AI migration completed successfully');

  } catch (error) {
    console.error('Error:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

migrateTomorrowAIStoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
