const db = require('../config/database');

async function debugForecastLogic() {
  try {
    console.log('=== DEBUGGING FORECAST CALCULATION LOGIC ===\n');
    
    // Test with a specific ML group that showed 36
    
    // 1. Check all sales for a specific date range
    console.log('1. Checking sales for December 2024:');
    const [decemberSales] = await db.execute(`
      SELECT ml_group_id, sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN '2024-12-01' AND '2024-12-31'
      ORDER BY ml_group_id, sale_date
    `);
    console.log(`   Found ${decemberSales.length} records`);
    if (decemberSales.length > 0) {
      console.table(decemberSales.slice(0, 20));
    }
    
    // 2. Check sales for December 2023
    console.log('\n2. Checking sales for December 2023:');
    const [december2023] = await db.execute(`
      SELECT ml_group_id, sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE sale_date BETWEEN '2023-12-01' AND '2023-12-31'
      ORDER BY ml_group_id, sale_date
    `);
    console.log(`   Found ${december2023.length} records`);
    if (december2023.length > 0) {
      console.table(december2023.slice(0, 20));
    }
    
    // 3. Check if there's any data for December at all
    console.log('\n3. Checking all December sales:');
    const [decemberSales] = await db.execute(`
      SELECT YEAR(sale_date) as year, COUNT(*) as count, SUM(actual_sales) as total
      FROM tomorrow_ai_daily_sales
      WHERE MONTH(sale_date) = 12
      GROUP BY YEAR(sale_date)
      ORDER BY year DESC
    `);
    console.table(decemberSales);
    
    // 4. Check the date range of all data
    console.log('\n4. Overall date range:');
    const [dateRange] = await db.execute(`
      SELECT 
        MIN(sale_date) as min_date,
        MAX(sale_date) as max_date,
        COUNT(*) as total
      FROM tomorrow_ai_daily_sales
    `);
    console.table(dateRange);
    
    // 5. Check which years have data
    console.log('\n5. Sales by year:');
    const [byYear] = await db.execute(`
      SELECT 
        YEAR(sale_date) as year,
        COUNT(*) as count,
        SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      GROUP BY YEAR(sale_date)
      ORDER BY year DESC
    `);
    console.table(byYear);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

debugForecastLogic();
