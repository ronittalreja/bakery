const db = require('../config/database');

async function checkLocalDB() {
  try {
    console.log('Checking LOCAL database...\n');
    
    // Check events
    const [events] = await db.execute(`
      SELECT event_name, event_date, year, is_fixed_date 
      FROM tomorrow_ai_events 
      WHERE event_date >= '2026-10-01'
      ORDER BY event_date ASC
      LIMIT 10
    `);
    console.log('Upcoming events in LOCAL DB:');
    console.table(events);
    
    // Check daily sales
    const [salesCount] = await db.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`\nTotal daily sales records: ${salesCount[0].total}`);
    
    // Check product master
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

checkLocalDB();
