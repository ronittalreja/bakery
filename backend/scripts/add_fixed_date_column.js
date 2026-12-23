const db = require('../config/database');

async function addFixedDateColumn() {
  try {
    console.log('Adding is_fixed_date column to tomorrow_ai_events table...');
    
    await db.execute(`
      ALTER TABLE tomorrow_ai_events 
      ADD COLUMN is_fixed_date BOOLEAN DEFAULT FALSE 
      AFTER event_type
    `);
    
    console.log('✅ Column added successfully');
    
    // Update known fixed-date events
    console.log('Updating known fixed-date events...');
    const fixedDateEvents = [
      'New Year',
      'Republic Day',
      'Independence Day',
      'Mother\'s Day',
      'Father\'s Day'
    ];
    
    const placeholders = fixedDateEvents.map(() => '?').join(',');
    await db.execute(`
      UPDATE tomorrow_ai_events 
      SET is_fixed_date = TRUE 
      WHERE event_name IN (${placeholders})
    `, fixedDateEvents);
    
    console.log(`✅ Updated ${fixedDateEvents.length} fixed-date events`);
    
    // Verify
    const [events] = await db.execute('SELECT event_name, is_fixed_date FROM tomorrow_ai_events LIMIT 10');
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

addFixedDateColumn();
