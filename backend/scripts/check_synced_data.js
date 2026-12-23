const db = require('../config/database');

async function checkSyncedData() {
  try {
    console.log('Checking tomorrow_ai_daily_sales table after sync...\n');
    
    // Check total records
    const [count] = await db.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`Total records: ${count[0].total}`);
    
    // Check date range
    const [dateRange] = await db.execute('SELECT MIN(sale_date) as min_date, MAX(sale_date) as max_date FROM tomorrow_ai_daily_sales');
    console.log(`Date range: ${dateRange[0].min_date} to ${dateRange[0].max_date}`);
    
    // Check unique ml_group_ids
    const [mlGroups] = await db.execute('SELECT COUNT(DISTINCT ml_group_id) as total FROM tomorrow_ai_daily_sales');
    console.log(`Unique ml_group_ids: ${mlGroups[0].total}`);
    
    // Check records for Christmas 2024 (Dec 24-25)
    const [christmasData] = await db.execute(`
      SELECT sale_date, ml_group_id, actual_sales 
      FROM tomorrow_ai_daily_sales 
      WHERE sale_date BETWEEN '2024-12-24' AND '2024-12-25'
      ORDER BY sale_date, ml_group_id
      LIMIT 20
    `);
    console.log(`\nRecords for Christmas 2024 (Dec 24-25): ${christmasData.length}`);
    if (christmasData.length > 0) {
      console.table(christmasData);
    }
    
    // Check records for 2023 Christmas
    const [christmas2023] = await db.execute(`
      SELECT sale_date, ml_group_id, actual_sales 
      FROM tomorrow_ai_daily_sales 
      WHERE sale_date BETWEEN '2023-12-24' AND '2023-12-25'
      ORDER BY sale_date, ml_group_id
      LIMIT 20
    `);
    console.log(`\nRecords for Christmas 2023 (Dec 24-25): ${christmas2023.length}`);
    if (christmas2023.length > 0) {
      console.table(christmas2023);
    }
    
    // Check sample recent data
    const [recentData] = await db.execute(`
      SELECT sale_date, ml_group_id, actual_sales 
      FROM tomorrow_ai_daily_sales 
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    console.log('\nRecent records:');
    console.table(recentData);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

checkSyncedData();
