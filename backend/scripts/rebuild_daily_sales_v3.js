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

    console.log('=== REBUILDING DAILY SALES WITH NEW ML GROUP IDS ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all products with their ml_group_id
    const [products] = await connection.execute(`
      SELECT product_id, ml_group_id
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
    `);
    
    console.log(`Found ${products.length} products`);
    
    // Build mapping: product_id -> ml_group_id
    const productToMLGroup = {};
    products.forEach(p => {
      if (p.ml_group_id) {
        productToMLGroup[p.product_id] = p.ml_group_id;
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
    
    // Get all credit notes (items are stored in JSON column)
    const [creditNotes] = await connection.execute(`
      SELECT 
        DATE(cn.return_date) as sale_date,
        cn.items
      FROM credit_notes cn
      WHERE cn.return_date IS NOT NULL AND cn.items IS NOT NULL
    `);
    
    console.log(`Found ${creditNotes.length} credit notes`);
    
    // Build sales map: sale_date + ml_group_id -> net_sales
    const salesMap = {};
    
    // Process invoice items (add)
    invoiceItems.forEach(item => {
      const mlGroupId = productToMLGroup[item.item_name];
      if (mlGroupId) {
        const key = `${item.sale_date}_${mlGroupId}`;
        if (!salesMap[key]) {
          salesMap[key] = 0;
        }
        salesMap[key] += item.qty;
      }
    });
    
    // Process credit notes (subtract) - items are JSON
    creditNotes.forEach(cn => {
      try {
        const items = JSON.parse(cn.items);
        if (Array.isArray(items)) {
          items.forEach(item => {
            const mlGroupId = productToMLGroup[item.item_name];
            if (mlGroupId) {
              const key = `${cn.sale_date}_${mlGroupId}`;
              if (!salesMap[key]) {
                salesMap[key] = 0;
              }
              salesMap[key] -= item.qty;
            }
          });
        }
      } catch (e) {
        console.error('Error parsing credit note items:', e.message);
      }
    });
    
    console.log(`Built ${Object.keys(salesMap).length} sales records`);
    
    // Delete existing daily sales
    const [deleteResult] = await connection.execute(`DELETE FROM tomorrow_ai_daily_sales`);
    console.log(`Deleted ${deleteResult.affectedRows} existing daily sales records`);
    
    // Insert new daily sales
    console.log('\nInserting new daily sales records...');
    let insertedCount = 0;
    
    for (const [key, actualSales] of Object.entries(salesMap)) {
      if (actualSales > 0) {
        const [saleDate, mlGroupId] = key.split('_');
        await connection.execute(`
          INSERT INTO tomorrow_ai_daily_sales (sale_date, ml_group_id, actual_sales)
          VALUES (?, ?, ?)
        `, [saleDate, mlGroupId, actualSales]);
        insertedCount++;
      }
    }
    
    console.log(`✅ Inserted ${insertedCount} daily sales records`);
    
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
