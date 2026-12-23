const mysql = require('mysql2/promise');

// DEPLOYED DATABASE CREDENTIALS
const pool = mysql.createPool({
  host: 'mysql-monginis-monginis.b.aivencloud.com',
  user: 'avnadmin',
  password: process.env.AIVEN_MONGINIS_DB_PASSWORD,
  database: 'defaultdb',
  port: 25841,
  ssl: {
    rejectUnauthorized: false
  }
});

async function checkChildrensDaySales() {
  try {
    console.log('=== CHECKING CHILDREN\'S DAY SALES DATA ===\n');
    
    // Children's Day is November 14
    // Check sales around this date for 2023, 2024, 2025
    
    const years = [2023, 2024, 2025];
    
    for (const year of years) {
      const eventDate = `${year}-11-14`;
      const startDate = `${year}-11-13`; // Day before
      
      console.log(`\n=== Year ${year} ===`);
      console.log(`Event date: ${eventDate}`);
      console.log(`Query range: ${startDate} to ${eventDate}`);
      
      const [sales] = await pool.execute(`
        SELECT ml_group_id, SUM(actual_sales) as total_sales, COUNT(*) as record_count
        FROM tomorrow_ai_daily_sales
        WHERE sale_date BETWEEN ? AND ?
        GROUP BY ml_group_id
        ORDER BY total_sales DESC
        LIMIT 10
      `, [startDate, eventDate]);
      
      console.log(`\nTop 10 ML groups by sales:`);
      console.table(sales);
      
      // Check total records for this date range
      const [total] = await pool.execute(`
        SELECT COUNT(*) as count, SUM(actual_sales) as total_sales
        FROM tomorrow_ai_daily_sales
        WHERE sale_date BETWEEN ? AND ?
      `, [startDate, eventDate]);
      
      console.log(`\nTotal records: ${total[0].count}, Total sales: ${total[0].total_sales}`);
    }
    
    // Check specific products that showed no data
    console.log('\n=== CHECKING SPECIFIC PRODUCTS ===');
    
    const sampleProducts = ['ALMOND DUTCH VEG PASTRY', 'BLACK FOREST VEG PASTRY', 'DEVILS DELITE VEG PASTRY'];
    
    for (const productName of sampleProducts) {
      const [product] = await pool.execute(`
        SELECT ml_group_id
        FROM tomorrow_ai_product_master
        WHERE name = ? AND item_type = 'DISPLAY' AND mapping_status = 'approved'
      `, [productName]);
      
      if (product.length > 0) {
        const mlGroupId = product[0].ml_group_id;
        console.log(`\n${productName}: ml_group_id = ${mlGroupId}`);
        
        // Check sales for this ML group around Children's Day
        const [sales] = await pool.execute(`
          SELECT sale_date, actual_sales
          FROM tomorrow_ai_daily_sales
          WHERE ml_group_id = ?
            AND sale_date LIKE '11-1%'
          ORDER BY sale_date DESC
          LIMIT 20
        `, [mlGroupId]);
        
        console.log(`Recent November sales:`);
        console.table(sales);
      }
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkChildrensDaySales();
