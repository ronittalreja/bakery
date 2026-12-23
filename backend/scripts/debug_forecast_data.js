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

async function debugForecastData() {
  let connection;
  try {
    connection = await pool.getConnection();

    console.log('=== DEBUGGING FORECAST DATA ===\n');

    // Check total daily sales records
    const [totalSales] = await connection.execute(`
      SELECT COUNT(*) as total, MIN(sale_date) as min_date, MAX(sale_date) as max_date
      FROM tomorrow_ai_daily_sales
    `);
    console.log('Total daily sales records:', totalSales[0]);

    // Check sales by year
    const [salesByYear] = await connection.execute(`
      SELECT YEAR(sale_date) as year, COUNT(*) as count, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      GROUP BY YEAR(sale_date)
      ORDER BY year DESC
    `);
    console.log('\nSales by year:');
    console.table(salesByYear);

    // Check product master ML groups
    const [productStats] = await connection.execute(`
      SELECT
        COUNT(*) as total_products,
        COUNT(CASE WHEN ml_group_id IS NOT NULL THEN 1 END) as with_ml_group,
        COUNT(CASE WHEN mapping_status = 'approved' THEN 1 END) as approved,
        COUNT(CASE WHEN item_type = 'DISPLAY' THEN 1 END) as display_items
      FROM tomorrow_ai_product_master
    `);
    console.log('\nProduct master stats:');
    console.table(productStats);

    // Check ML group distribution
    const [mlGroupDist] = await connection.execute(`
      SELECT ml_group_id, COUNT(*) as product_count
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved' AND ml_group_id IS NOT NULL
      GROUP BY ml_group_id
      ORDER BY product_count DESC
      LIMIT 20
    `);
    console.log('\nTop 20 ML groups by product count:');
    console.table(mlGroupDist);

    // Check daily sales by ML group
    const [salesByMLGroup] = await connection.execute(`
      SELECT ml_group_id, COUNT(*) as record_count, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      GROUP BY ml_group_id
      ORDER BY total_sales DESC
      LIMIT 20
    `);
    console.log('\nTop 20 ML groups by sales:');
    console.table(salesByMLGroup);

    // Check specific sample: ALMOND DUTCH VEG PASTRY
    const [almondSample] = await connection.execute(`
      SELECT product_id, name, ml_group_id, item_type, mapping_status
      FROM tomorrow_ai_product_master
      WHERE name LIKE '%ALMOND DUTCH%'
    `);
    console.log('\nALMOND DUTCH products:');
    console.table(almondSample);

    // Check sales for that ML group
    if (almondSample.length > 0 && almondSample[0].ml_group_id) {
      const mlGroupId = almondSample[0].ml_group_id;
      const [almondSales] = await connection.execute(`
        SELECT sale_date, actual_sales, YEAR(sale_date) as year
        FROM tomorrow_ai_daily_sales
        WHERE ml_group_id = ?
        ORDER BY sale_date DESC
        LIMIT 20
      `, [mlGroupId]);
      console.log(`\nSales for ML group ${mlGroupId}:`);
      console.table(almondSales);
    }

    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

debugForecastData();
