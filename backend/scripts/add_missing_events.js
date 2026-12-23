const db = require('../config/database');

async function addMissingEvents() {
  try {
    const currentYear = new Date().getFullYear();
    const years = [2023, 2024, 2025, 2026];
    
    const eventsToAdd = [
      { name: 'New Year Eve', type: 'HOLIDAY', month: 12, day: 31, fixed: true, description: 'New Year Eve' },
      { name: 'Children Day', type: 'SPECIAL_DAY', month: 11, day: 14, fixed: true, description: 'Children Day' }
    ];
    
    let added = 0;
    let skipped = 0;
    
    for (const event of eventsToAdd) {
      for (const year of years) {
        // Check if exists
        const [existing] = await db.execute(`
          SELECT id FROM tomorrow_ai_events 
          WHERE event_name = ? AND year = ?
        `, [event.name, year]);
        
        if (existing.length > 0) {
          skipped++;
          console.log(`⊘ Skipped: ${event.name} ${year} - already exists`);
          continue;
        }
        
        const eventDate = new Date(year, event.month - 1, event.day);
        
        await db.execute(`
          INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, is_fixed_date)
          VALUES (?, ?, ?, ?, ?, ?)
        `, [
          event.name,
          event.type,
          eventDate.toISOString().split('T')[0],
          year,
          event.description,
          event.fixed
        ]);
        
        added++;
        console.log(`✓ Added: ${event.name} ${year} - ${eventDate.toISOString().split('T')[0]}`);
      }
    }
    
    console.log('\n=== SUMMARY ===');
    console.log(`Added: ${added}`);
    console.log(`Skipped: ${skipped}`);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

addMissingEvents();
