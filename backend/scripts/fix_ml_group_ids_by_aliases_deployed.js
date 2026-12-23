const mysql = require('mysql2/promise');

// DEPLOYED DATABASE CREDENTIALS - USER NEEDS TO UPDATE THESE
const pool = mysql.createPool({
  host: 'mysql-3f2e2f5a-ronittalreja.a.aivencloud.com',
  user: 'avnadmin',
  password: process.env.AIVEN_DB_PASSWORD,
  database: 'defaultdb',
  port: 23456,
  ssl: {
    rejectUnauthorized: false
  }
});

async function fixMLGroupIdsByAliases() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING ML GROUP IDs BASED ON ALIASES (DEPLOYED) ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all products with their aliases
    const [productsWithAliases] = await connection.execute(`
      SELECT 
        pm.product_id,
        pm.name,
        pm.ml_group_id as current_ml_group,
        a.product_id as target_product_id,
        target_pm.name as target_name,
        target_pm.ml_group_id as target_ml_group
      FROM tomorrow_ai_product_master pm
      LEFT JOIN tomorrow_ai_product_aliases a ON pm.product_id = a.historical_item_code
      LEFT JOIN tomorrow_ai_product_master target_pm ON a.product_id = target_pm.product_id
      WHERE pm.item_type = 'DISPLAY' 
        AND pm.mapping_status = 'approved'
        AND a.product_id IS NOT NULL
      ORDER BY target_product_id, pm.product_id
    `);
    
    console.log(`Found ${productsWithAliases.length} products with aliases`);
    
    // Group by target product
    const aliasGroups = {};
    productsWithAliases.forEach(row => {
      const targetId = row.target_product_id;
      if (!aliasGroups[targetId]) {
        aliasGroups[targetId] = {
          target_name: row.target_name,
          target_ml_group: row.target_ml_group,
          products: []
        };
      }
      aliasGroups[targetId].products.push(row);
    });
    
    console.log(`\nFound ${Object.keys(aliasGroups).length} alias groups`);
    
    // Show groups
    Object.entries(aliasGroups).forEach(([targetId, group]) => {
      console.log(`\nTarget: ${group.target_name} (ml_group: ${group.target_ml_group})`);
      group.products.forEach(p => {
        console.log(`  - ${p.name} (current: ${p.current_ml_group})`);
      });
    });
    
    // For each group, assign the target's ml_group_id to all products
    console.log('\n=== ASSIGNING COMMON ML GROUP IDs ===');
    let updatedCount = 0;
    
    for (const [targetId, group] of Object.entries(aliasGroups)) {
      const commonGroupId = group.target_ml_group;
      
      if (!commonGroupId) {
        console.log(`\nSkipping ${group.target_name} - target has no ml_group_id`);
        continue;
      }
      
      console.log(`\nGroup: ${group.target_name} -> ${commonGroupId}`);
      
      for (const product of group.products) {
        if (product.current_ml_group !== commonGroupId) {
          await connection.execute(`
            UPDATE tomorrow_ai_product_master 
            SET ml_group_id = ? 
            WHERE product_id = ?
          `, [commonGroupId, product.product_id]);
          console.log(`  Updated: ${product.name} (${product.current_ml_group} -> ${commonGroupId})`);
          updatedCount++;
        }
      }
    }
    
    console.log(`\n✅ Updated ${updatedCount} products with common ML group IDs`);
    
    // Re-enable foreign key checks
    await connection.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('Re-enabled foreign key checks');
    
    await connection.commit();
    
    // Verify
    const [afterUpdate] = await connection.execute(`
      SELECT ml_group_id, COUNT(*) as count
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
      GROUP BY ml_group_id
      ORDER BY count DESC
      LIMIT 20
    `);
    
    console.log('\nML group distribution after update:');
    console.table(afterUpdate);
    
    console.log('\n✅ ML GROUP ID FIX COMPLETED SUCCESSFULLY');
    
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

fixMLGroupIdsByAliases();
