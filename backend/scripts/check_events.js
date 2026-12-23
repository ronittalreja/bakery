const db = require('../config/database');

async function checkEvents() {
  try {
    const today = new Date().toISOString().split('T')[0];
    
    console.log('Checking tomorrow_ai_events table...\n');
    console.log(`Today: ${today}\n`);
    
    // All events
    const [allEvents] = await db.execute(`
      SELECT event_name, event_date, year, is_fixed_date 
      FROM tomorrow_ai_events 
      ORDER BY event_date DESC
      LIMIT 20
    `);
    console.log('All events (recent):');
    console.table(allEvents);
    
    // Upcoming events (>= today)
    const [upcoming] = await db.execute(`
      SELECT event_name, event_date, year, is_fixed_date 
      FROM tomorrow_ai_events 
      WHERE event_date >= ?
      ORDER BY event_date ASC
      LIMIT 10
    `, [today]);
    console.log('\nUpcoming events:');
    console.table(upcoming);
    
    // Check for New Year Eve and Children's Day
    const [specificEvents] = await db.execute(`
      SELECT event_name, event_date, year, is_fixed_date 
      FROM tomorrow_ai_events 
      WHERE event_name IN ('New Year Eve', 'Children Day')
      ORDER BY year DESC
    `);
    console.log('\nNew Year Eve and Children Day events:');
    console.table(specificEvents);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

checkEvents();
