const db = require('../config/database');

async function addEventStatusColumn() {
  try {
    console.log('Adding status column to tomorrow_ai_events table...');
    
    await db.execute(`
      ALTER TABLE tomorrow_ai_events 
      ADD COLUMN status ENUM('pending', 'approved', 'rejected') DEFAULT 'pending' 
      AFTER is_fixed_date
    `);
    
    console.log('✅ Column added successfully');
    
    // Update existing events to approved
    console.log('Updating existing events to approved status...');
    await db.execute(`
      UPDATE tomorrow_ai_events 
      SET status = 'approved' 
      WHERE status = 'pending'
    `);
    
    console.log('✅ Existing events marked as approved');
    
    // Verify
    const [events] = await db.execute('SELECT event_name, year, status FROM tomorrow_ai_events LIMIT 10');
    console.log('\nSample events:');
    console.table(events);
    
    process.exit(0);
  } catch (error) {
    if (error.code === 'ER_DUP_FIELDNAME') {
      console.log('Column already exists, skipping...');
      process.exit(0);
    }
    console.error('Error:', error);
    process.exit(1);
  }
}

addEventStatusColumn();
