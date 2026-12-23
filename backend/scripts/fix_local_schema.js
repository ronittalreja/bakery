const db = require('../config/database');

async function fixLocalSchema() {
  try {
    console.log('Fixing local database schema...\n');
    
    // Check if mapping_status column exists in product_master
    const [columns] = await db.execute(`
      SELECT COLUMN_NAME 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE TABLE_NAME = 'tomorrow_ai_product_master' 
      AND TABLE_SCHEMA = DATABASE()
    `);
    
    const columnNames = columns.map(c => c.COLUMN_NAME);
    console.log('Existing columns in tomorrow_ai_product_master:', columnNames);
    
    // Add missing columns if they don't exist
    if (!columnNames.includes('mapping_status')) {
      console.log('Adding mapping_status column...');
      await db.execute(`
        ALTER TABLE tomorrow_ai_product_master 
        ADD COLUMN mapping_status ENUM('pending', 'approved', 'notforuse') DEFAULT 'pending'
      `);
      console.log('✅ Added mapping_status');
    }
    
    if (!columnNames.includes('item_type')) {
      console.log('Adding item_type column...');
      await db.execute(`
        ALTER TABLE tomorrow_ai_product_master 
        ADD COLUMN item_type ENUM('DISPLAY', 'STOCK') DEFAULT 'DISPLAY'
      `);
      console.log('✅ Added item_type');
    }
    
    if (!columnNames.includes('active')) {
      console.log('Adding active column...');
      await db.execute(`
        ALTER TABLE tomorrow_ai_product_master 
        ADD COLUMN active BOOLEAN DEFAULT TRUE
      `);
      console.log('✅ Added active');
    }
    
    // Check if is_fixed_date column exists in events table
    const [eventColumns] = await db.execute(`
      SELECT COLUMN_NAME 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE TABLE_NAME = 'tomorrow_ai_events' 
      AND TABLE_SCHEMA = DATABASE()
    `);
    
    const eventColumnNames = eventColumns.map(c => c.COLUMN_NAME);
    
    if (!eventColumnNames.includes('is_fixed_date')) {
      console.log('Adding is_fixed_date column to events...');
      await db.execute(`
        ALTER TABLE tomorrow_ai_events 
        ADD COLUMN is_fixed_date BOOLEAN DEFAULT FALSE
      `);
      console.log('✅ Added is_fixed_date to events');
      
      // Update known fixed-date events
      const fixedDateEvents = ['New Year', 'Republic Day', 'Independence Day', 'New Year Eve', 'Children Day'];
      const placeholders = fixedDateEvents.map(() => '?').join(',');
      await db.execute(`
        UPDATE tomorrow_ai_events 
        SET is_fixed_date = TRUE 
        WHERE event_name IN (${placeholders})
      `, fixedDateEvents);
      console.log('✅ Updated fixed-date events');
    }
    
    console.log('\n✅ Schema fix completed');
    
    // Verify
    const [products] = await db.execute(`
      SELECT COUNT(*) as total, 
             SUM(CASE WHEN mapping_status = 'approved' THEN 1 ELSE 0 END) as approved,
             SUM(CASE WHEN mapping_status = 'pending' THEN 1 ELSE 0 END) as pending
      FROM tomorrow_ai_product_master
    `);
    console.log('\nProduct master stats:');
    console.table(products);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixLocalSchema();
