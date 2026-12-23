const db = require('../config/database');

/**
 * Auto-generate event entries for future years
 * - Fixed-date events: Auto-generate with same month/day
 * - Dynamic-date events: Mark as requiring manual date entry
 */
async function autoGenerateEvents() {
  try {
    const currentYear = new Date().getFullYear();
    const yearsToGenerate = [currentYear + 1, currentYear + 2]; // Generate for next 2 years
    
    console.log(`Auto-generating events for years: ${yearsToGenerate.join(', ')}`);
    
    // Get all unique event names with their fixed-date status
    const [events] = await db.execute(`
      SELECT DISTINCT event_name, event_type, description, is_fixed_date, 
             MIN(event_date) as first_event_date
      FROM tomorrow_ai_events
      GROUP BY event_name, event_type, description, is_fixed_date
      ORDER BY event_name
    `);
    
    console.log(`Found ${events.length} unique event types`);
    
    let generated = 0;
    let skipped = 0;
    let needsManual = 0;
    
    for (const year of yearsToGenerate) {
      console.log(`\nGenerating events for year ${year}...`);
      
      for (const event of events) {
        // Check if event already exists for this year
        const [existing] = await db.execute(`
          SELECT id FROM tomorrow_ai_events 
          WHERE event_name = ? AND year = ?
        `, [event.event_name, year]);
        
        if (existing.length > 0) {
          skipped++;
          console.log(`  ⊘ Skipped: ${event.event_name} (${year}) - already exists`);
          continue;
        }
        
        if (event.is_fixed_date) {
          // Fixed-date event: Use same month/day from first occurrence
          const firstDate = new Date(event.first_event_date);
          const eventDate = new Date(year, firstDate.getMonth(), firstDate.getDate());
          
          await db.execute(`
            INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, is_fixed_date)
            VALUES (?, ?, ?, ?, ?, ?)
          `, [
            event.event_name,
            event.event_type,
            eventDate.toISOString().split('T')[0],
            year,
            event.description,
            true
          ]);
          
          generated++;
          console.log(`  ✓ Generated: ${event.event_name} (${year}) - ${eventDate.toISOString().split('T')[0]}`);
        } else {
          // Dynamic-date event: Create placeholder requiring manual date
          await db.execute(`
            INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, is_fixed_date)
            VALUES (?, ?, ?, ?, ?, ?)
          `, [
            event.event_name,
            event.event_type,
            `${year}-01-01`, // Placeholder date
            year,
            `${event.description} - DATE TO BE UPDATED`,
            false
          ]);
          
          needsManual++;
          console.log(`  ⚠ Placeholder: ${event.event_name} (${year}) - needs manual date update`);
        }
      }
    }
    
    console.log('\n=== SUMMARY ===');
    console.log(`Generated: ${generated}`);
    console.log(`Skipped: ${skipped}`);
    console.log(`Needs manual date update: ${needsManual}`);
    
    console.log('\nEvents requiring manual date updates:');
    const [placeholders] = await db.execute(`
      SELECT event_name, year, event_date 
      FROM tomorrow_ai_events 
      WHERE event_date LIKE '%-01-01' AND description LIKE '%DATE TO BE UPDATED%'
      ORDER BY year, event_name
    `);
    
    if (placeholders.length > 0) {
      console.table(placeholders);
      console.log('\nTo update dates, run:');
      console.log('UPDATE tomorrow_ai_events SET event_date = "YYYY-MM-DD" WHERE event_name = "EVENT_NAME" AND year = YEAR;');
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

autoGenerateEvents();
