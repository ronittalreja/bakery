const db = require('../config/database');

async function fixMLGroups() {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING ML GROUP IDs ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all approved DISPLAY products
    const [products] = await connection.execute(`
      SELECT product_id, name, ml_group_id
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
      ORDER BY name
    `);
    
    console.log(`Found ${products.length} approved DISPLAY products`);
    
    // Create mapping of base names to products
    const productGroups = {};
    
    products.forEach(product => {
      // Extract base name (remove size, variant, parentheses at end)
      let baseName = product.name
        .replace(/\s*-\s*[A-Z]+\s*$/g, '') // Remove trailing size like " - S", " - L"
        .replace(/\s*-\s*\d+.*$/g, '') // Remove trailing numbers
        .replace(/\s*\(.*$/g, '') // Remove parentheses content
        .replace(/\s*VEG\s*$/g, '') // Remove trailing VEG
        .replace(/\s*PASTRY\s*$/g, '') // Remove trailing PASTRY
        .replace(/\s*-\s*$/g, '') // Remove trailing dash
        .trim()
        .toUpperCase();
      
      // If base name is too short, use full name
      if (baseName.length < 5) {
        baseName = product.name.toUpperCase();
      }
      
      if (!productGroups[baseName]) {
        productGroups[baseName] = [];
      }
      productGroups[baseName].push(product);
    });
    
    console.log(`\nIdentified ${Object.keys(productGroups).length} product groups`);
    
    // Show groups with multiple products
    const multiProductGroups = Object.entries(productGroups).filter(([_, prods]) => prods.length > 1);
    console.log(`\nGroups with multiple products (${multiProductGroups.length}):`);
    
    multiProductGroups.forEach(([baseName, prods]) => {
      console.log(`\n${baseName}:`);
      prods.forEach(p => {
        console.log(`  - ${p.name} (ml_group_id: ${p.ml_group_id || 'NULL'})`);
      });
    });
    
    // Create mapping of old ml_group_id to new ml_group_id
    const mlGroupMapping = {};
    
    for (const [baseName, prods] of Object.entries(productGroups)) {
      // Use base name as ml_group_id (sanitize)
      const newGroupId = baseName.replace(/[^A-Z0-9_]/g, '_');
      
      prods.forEach(product => {
        if (product.ml_group_id && product.ml_group_id !== newGroupId) {
          mlGroupMapping[product.ml_group_id] = newGroupId;
        }
      });
    }
    
    console.log(`\n=== ML GROUP MAPPING ===`);
    console.log(`Found ${Object.keys(mlGroupMapping).length} ml_group_id changes needed`);
    
    // For each new ml_group_id, aggregate sales from all old ml_group_ids
    console.log('\nAggregating sales data...');
    const aggregatedSales = {};
    
    for (const [oldGroupId, newGroupId] of Object.entries(mlGroupMapping)) {
      const [sales] = await connection.execute(`
        SELECT sale_date, SUM(actual_sales) as total_sales
        FROM tomorrow_ai_daily_sales 
        WHERE ml_group_id = ?
        GROUP BY sale_date
      `, [oldGroupId]);
      
      sales.forEach(sale => {
        const key = `${sale.sale_date}_${newGroupId}`;
        if (!aggregatedSales[key]) {
          aggregatedSales[key] = { sale_date: sale.sale_date, ml_group_id: newGroupId, total_sales: 0 };
        }
        aggregatedSales[key].total_sales += sale.total_sales;
      });
    }
    
    console.log(`Aggregated ${Object.keys(aggregatedSales).length} sales records`);
    
    // Delete old sales records
    console.log('\nDeleting old sales records...');
    const oldGroupIds = Object.keys(mlGroupMapping);
    const placeholders = oldGroupIds.map(() => '?').join(',');
    const [deleteResult] = await connection.execute(`
      DELETE FROM tomorrow_ai_daily_sales 
      WHERE ml_group_id IN (${placeholders})
    `, oldGroupIds);
    console.log(`✅ Deleted ${deleteResult.affectedRows} old sales records`);
    
    // Insert new aggregated sales records
    console.log('\nInserting new aggregated sales records...');
    let insertedCount = 0;
    for (const [key, sale] of Object.entries(aggregatedSales)) {
      await connection.execute(`
        INSERT INTO tomorrow_ai_daily_sales (sale_date, ml_group_id, actual_sales)
        VALUES (?, ?, ?)
      `, [sale.sale_date, sale.ml_group_id, sale.total_sales]);
      insertedCount++;
    }
    console.log(`✅ Inserted ${insertedCount} new sales records`);
    
    // Then, update tomorrow_ai_product_master
    console.log('\nUpdating tomorrow_ai_product_master...');
    let productsUpdated = 0;
    
    for (const [baseName, prods] of Object.entries(productGroups)) {
      const newGroupId = baseName.replace(/[^A-Z0-9_]/g, '_');
      
      for (const product of prods) {
        if (product.ml_group_id !== newGroupId) {
          await connection.execute(`
            UPDATE tomorrow_ai_product_master 
            SET ml_group_id = ? 
            WHERE product_id = ?
          `, [newGroupId, product.product_id]);
          productsUpdated++;
        }
      }
    }
    
    console.log(`✅ Updated ${productsUpdated} products with new ml_group_id`);
    
    // Re-enable foreign key checks
    await connection.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('Re-enabled foreign key checks');
    
    await connection.commit();
    
    // Verify
    const [afterUpdate] = await db.execute(`
      SELECT ml_group_id, COUNT(*) as count
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
      GROUP BY ml_group_id
      ORDER BY count DESC
      LIMIT 20
    `);
    
    console.log('\nML group distribution after update:');
    console.table(afterUpdate);
    
    console.log('\n✅ ML GROUP FIX COMPLETED SUCCESSFULLY');
    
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

fixMLGroups();
