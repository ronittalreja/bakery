const db = require('../config/database');

async function checkTableStructure() {
  try {
    const [structure] = await db.execute('DESCRIBE tomorrow_ai_events');
    console.log('tomorrow_ai_events table structure:');
    console.table(structure);
    
    const [sampleData] = await db.execute('SELECT * FROM tomorrow_ai_events LIMIT 5');
    console.log('\nSample data:');
    console.table(sampleData);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

checkTableStructure();
