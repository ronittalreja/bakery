const db = require('../config/database');

async function debugDeployedForecast() {
  try {
    console.log('=== DEBUGGING DEPLOYED FORECAST ===\n');
    
    // 1. Check daily sales
    const [salesCount] = await db.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`1. Daily sales records: ${salesCount[0].total}`);
    
    if (salesCount[0].total > 0) {
      const [dateRange] = await db.execute('SELECT MIN(sale_date) as min_date, MAX(sale_date) as max_date FROM tomorrow_ai_daily_sales');
      console.log(`   Date range: ${dateRange[0].min_date} to ${dateRange[0].max_date}`);
      
      // Check December 2024
      const [december2024] = await db.execute(`
        SELECT COUNT(*) as total, SUM(actual_sales) as total_sales
        FROM tomorrow_ai_daily_sales 
        WHERE sale_date BETWEEN '2024-12-01' AND '2024-12-31'
      `);
      console.log(`   December 2024: ${december2024[0].total} records, ${december2024[0].total_sales} total sales`);
      
      // Check December 2023
      const [december2023] = await db.execute(`
        SELECT COUNT(*) as total, SUM(actual_sales) as total_sales
        FROM tomorrow_ai_daily_sales 
        WHERE sale_date BETWEEN '2023-12-01' AND '2023-12-31'
      `);
      console.log(`   December 2023: ${december2023[0].total} records, ${december2023[0].total_sales} total sales`);
    }
    
    // 2. Check product master
    const [products] = await db.execute(`
      SELECT COUNT(*) as total, 
             SUM(CASE WHEN mapping_status = 'approved' THEN 1 ELSE 0 END) as approved,
             SUM(CASE WHEN mapping_status = 'pending' THEN 1 ELSE 0 END) as pending,
             SUM(CASE WHEN item_type = 'DISPLAY' THEN 1 ELSE 0 END) as display_count
      FROM tomorrow_ai_product_master
    `);
    console.log(`\n2. Product master:`);
    console.log(`   Total: ${products[0].total}`);
    console.log(`   Approved: ${products[0].approved}`);
    console.log(`   Pending: ${products[0].pending}`);
    console.log(`   DISPLAY items: ${products[0].display_count}`);
    
    // 3. Check events
    const [events] = await db.execute(`
      SELECT COUNT(*) as total FROM tomorrow_ai_events
    `);
    console.log(`\n3. Events: ${events[0].total}`);
    
    // 4. Check if ml_group_ids match between tables
    const [mlGroupsInSales] = await db.execute('SELECT COUNT(DISTINCT ml_group_id) as total FROM tomorrow_ai_daily_sales');
    const [mlGroupsInProducts] = await db.execute('SELECT COUNT(DISTINCT ml_group_id) as total FROM tomorrow_ai_product_master WHERE ml_group_id IS NOT NULL');
    console.log(`\n4. ML Group IDs:`);
    console.log(`   In daily_sales: ${mlGroupsInSales[0].total}`);
    console.log(`   In product_master: ${mlGroupsInProducts[0].total}`);
    
    // 5. Sample forecast query for Christmas
    console.log(`\n5. Testing forecast query for Christmas 2024...`);
    const [forecastTest] = await db.execute(`
      SELECT 
        pm.ml_group_id,
        pm.name,
        COALESCE(SUM(ds.actual_sales), 0) as total_sales
      FROM tomorrow_ai_product_master pm
      LEFT JOIN tomorrow_ai_daily_sales ds ON pm.ml_group_id = ds.ml_group_id
        AND ds.sale_date BETWEEN '2024-12-24' AND '2024-12-25'
      WHERE pm.item_type = 'DISPLAY' 
        AND pm.active = TRUE 
        AND pm.mapping_status = 'approved'
      GROUP BY pm.ml_group_id, pm.name
      ORDER BY total_sales DESC
      LIMIT 10
    `);
    console.log(`   Sample forecast results:`);
    console.table(forecastTest);
    
    // 6. Check for NULL ml_group_ids
    const [nullGroups] = await db.execute(`
      SELECT COUNT(*) as total FROM tomorrow_ai_product_master WHERE ml_group_id IS NULL
    `);
    console.log(`\n6. Products with NULL ml_group_id: ${nullGroups[0].total}`);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

debugDeployedForecast();
