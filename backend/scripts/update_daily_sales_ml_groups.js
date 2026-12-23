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

async function updateDailySalesMLGroups() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== UPDATING DAILY SALES ML GROUP IDS ===\n');
    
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
    
    // Get all daily sales records
    const [dailySales] = await connection.execute(`
      SELECT id, ml_group_id
      FROM tomorrow_ai_daily_sales
    `);
    
    console.log(`Found ${dailySales.length} daily sales records`);
    
    // Update daily sales with new ml_group_id based on product_id
    // But wait - daily_sales doesn't have product_id, it has ml_group_id
    // We need to map old ml_group_id to new ml_group_id
    
    // Get the mapping from the alias relationships
    const [aliases] = await connection.execute(`
      SELECT 
        historical_item_code as source_id,
        product_id as target_id
      FROM tomorrow_ai_product_aliases
    `);
    
    // Build old -> new ml_group_id mapping
    const oldToNewMLGroup = {};
    
    // For each alias, the source product's old ml_group_id should map to target's new ml_group_id
    for (const alias of aliases) {
      const sourceProduct = products.find(p => p.product_id === alias.source_id);
      const targetProduct = products.find(p => p.product_id === alias.target_id);
      
      if (sourceProduct && targetProduct && sourceProduct.ml_group_id && targetProduct.ml_group_id) {
        // If they have different ml_group_ids, map old to new
        if (sourceProduct.ml_group_id !== targetProduct.ml_group_id) {
          oldToNewMLGroup[sourceProduct.ml_group_id] = targetProduct.ml_group_id;
        }
      }
    }
    
    console.log(`Found ${Object.keys(oldToNewMLGroup).length} ml_group_id mappings`);
    console.log('Sample mappings:');
    Object.entries(oldToNewMLGroup).slice(0, 10).forEach(([old, newId]) => {
      console.log(`  ${old} -> ${newId}`);
    });
    
    // Update daily sales
    console.log('\nUpdating daily sales records...');
    let updatedCount = 0;
    
    for (const [oldGroupId, newGroupId] of Object.entries(oldToNewMLGroup)) {
      const [result] = await connection.execute(`
        UPDATE tomorrow_ai_daily_sales 
        SET ml_group_id = ? 
        WHERE ml_group_id = ?
      `, [newGroupId, oldGroupId]);
      
      if (result.affectedRows > 0) {
        console.log(`  Updated ${result.affectedRows} records: ${oldGroupId} -> ${newGroupId}`);
        updatedCount += result.affectedRows;
      }
    }
    
    console.log(`\n✅ Updated ${updatedCount} daily sales records`);
    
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
    
    console.log('\nDaily sales ML group distribution after update:');
    console.table(afterUpdate);
    
    console.log('\n✅ DAILY SALES ML GROUP UPDATE COMPLETED SUCCESSFULLY');
    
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

updateDailySalesMLGroups();
