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

async function rebuildDailySales() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== REBUILDING DAILY SALES (INVOICES ONLY) ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all products with their ml_group_id
    const [products] = await connection.execute(`
      SELECT product_id, name, ml_group_id
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
    `);
    
    console.log(`Found ${products.length} products`);
    
    // Build mapping: name -> ml_group_id
    const nameToMLGroup = {};
    products.forEach(p => {
      if (p.ml_group_id) {
        nameToMLGroup[p.name] = p.ml_group_id;
      }
    });
    
    // Get all invoice items
    const [invoiceItems] = await connection.execute(`
      SELECT 
        DATE(i.invoice_date) as sale_date,
        ii.item_name,
        ii.qty
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE i.invoice_date IS NOT NULL
    `);
    
    console.log(`Found ${invoiceItems.length} invoice items`);
    
    // Build sales map: sale_date + ml_group_id -> net_sales
    const salesMap = {};
    let matchedCount = 0;
    
    // Process invoice items (add)
    invoiceItems.forEach(item => {
      const mlGroupId = nameToMLGroup[item.item_name];
      if (mlGroupId) {
        matchedCount++;
        // Convert date to YYYY-MM-DD format
        let saleDate;
        if (item.sale_date instanceof Date) {
          saleDate = item.sale_date.toISOString().split('T')[0];
        } else if (typeof item.sale_date === 'string') {
          saleDate = item.sale_date.split('T')[0];
        } else {
          saleDate = String(item.sale_date);
        }
        
        const key = `${saleDate}_${mlGroupId}`;
        if (!salesMap[key]) {
          salesMap[key] = 0;
        }
        salesMap[key] += item.qty;
      }
    });
    
    console.log(`Matched ${matchedCount} invoice items to products`);
    console.log(`Built ${Object.keys(salesMap).length} sales records`);
    
    // Delete existing daily sales
    const [deleteResult] = await connection.execute(`DELETE FROM tomorrow_ai_daily_sales`);
    console.log(`Deleted ${deleteResult.affectedRows} existing daily sales records`);
    
    // Insert new daily sales
    console.log('\nInserting new daily sales records...');
    let insertedCount = 0;
    const totalRecords = Object.keys(salesMap).length;
    const startTime = Date.now();
    
    for (const [key, actualSales] of Object.entries(salesMap)) {
      if (actualSales > 0) {
        const [saleDate, mlGroupId] = key.split('_');
        await connection.execute(`
          INSERT INTO tomorrow_ai_daily_sales (sale_date, ml_group_id, actual_sales)
          VALUES (?, ?, ?)
        `, [saleDate, mlGroupId, actualSales]);
        insertedCount++;
        
        // Progress tracker every 100 records
        if (insertedCount % 100 === 0) {
          const elapsed = (Date.now() - startTime) / 1000;
          const remaining = (elapsed / insertedCount) * (totalRecords - insertedCount);
          const percent = Math.round(insertedCount/totalRecords*100);
          console.log(`  Progress: ${insertedCount}/${totalRecords} (${percent}%) - Elapsed: ${Math.round(elapsed)}s, ETA: ${Math.round(remaining)}s`);
        }
      }
    }
    
    const totalTime = (Date.now() - startTime) / 1000;
    console.log(`✅ Inserted ${insertedCount} daily sales records in ${Math.round(totalTime)}s`);
    
    // Re-enable foreign key checks
    await connection.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('Re-enabled foreign key checks');
    
    await connection.commit();
    
    // Verify
    const [afterUpdate] = await connection.execute(`
      SELECT ml_group_id, COUNT(*) as count
      FROM tomorrow_ai_daily_sales
      GROUP BY ml_group_id
      ORDER BY count DESC
      LIMIT 20
    `);
    
    console.log('\nDaily sales ML group distribution after rebuild:');
    console.table(afterUpdate);
    
    // Check date range
    const [dateRange] = await connection.execute(`
      SELECT MIN(sale_date) as min_date, MAX(sale_date) as max_date, COUNT(*) as total
      FROM tomorrow_ai_daily_sales
    `);
    
    console.log('\nDate range:');
    console.table(dateRange);
    
    console.log('\n✅ DAILY SALES REBUILD COMPLETED SUCCESSFULLY');
    
    process.exit(0);
  } catch (error) {
    if (connection) {
      await connection.execute('SET FOREIGN_KEY_CHECKS = 1');
      await connection.rollback();
    }
    console.error('Error:', error.message);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

rebuildDailySales();
