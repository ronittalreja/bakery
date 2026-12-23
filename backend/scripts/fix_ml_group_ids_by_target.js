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

async function fixMLGroupIdsByTarget() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING ML GROUP IDS - PRODUCTS WITH SAME TARGET ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all approved DISPLAY products
    const [allProducts] = await connection.execute(`
      SELECT product_id, name, ml_group_id
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
    `);
    
    console.log(`Found ${allProducts.length} approved DISPLAY products`);
    
    // Build product lookup
    const productMap = {};
    allProducts.forEach(p => {
      productMap[p.product_id] = p;
    });
    
    // Get all aliases
    const [aliases] = await connection.execute(`
      SELECT 
        historical_item_code as source_id,
        product_id as target_id
      FROM tomorrow_ai_product_aliases
    `);
    
    console.log(`Found ${aliases.length} alias relationships`);
    
    // Build groups: all products that map to the same target should have same ml_group_id
    const targetGroups = {};
    
    aliases.forEach(alias => {
      const source = alias.source_id;
      const target = alias.target_id;
      
      // Both source and target should be in the same group
      if (!targetGroups[target]) {
        targetGroups[target] = new Set();
      }
      targetGroups[target].add(source);
      targetGroups[target].add(target);
    });
    
    // Convert to array of components
    const components = [];
    Object.entries(targetGroups).forEach(([targetId, productIds]) => {
      const component = [];
      productIds.forEach(id => {
        if (productMap[id]) {
          component.push(productMap[id]);
        }
      });
      if (component.length > 0) {
        components.push(component);
      }
    });
    
    // Also add products that have no aliases (single products)
    const productsWithAliases = new Set();
    aliases.forEach(a => {
      productsWithAliases.add(a.source_id);
      productsWithAliases.add(a.target_id);
    });
    
    allProducts.forEach(p => {
      if (!productsWithAliases.has(p.product_id)) {
        components.push([p]);
      }
    });
    
    console.log(`\nFound ${components.length} groups`);
    
    // Show groups with multiple products
    const multiProductComponents = components.filter(c => c.length > 1);
    console.log(`\nGroups with multiple products (${multiProductComponents.length}):`);
    
    multiProductComponents.forEach((component, idx) => {
      console.log(`\nGroup ${idx + 1}:`);
      component.forEach(p => {
        console.log(`  - ${p.name} (${p.product_id}) - ml_group: ${p.ml_group_id || 'NULL'}`);
      });
    });
    
    // Assign common numeric ML group IDs to each group
    console.log('\n=== ASSIGNING COMMON NUMERIC ML GROUP IDS ===');
    let updatedCount = 0;
    
    for (let i = 0; i < components.length; i++) {
      const component = components[i];
      
      // For single-product components, keep existing if it's numeric, otherwise assign new
      // For multi-product components, assign common numeric ID
      let commonGroupId;
      
      if (component.length === 1) {
        const existing = component[0].ml_group_id;
        if (existing && /^\d+$/.test(existing)) {
          commonGroupId = existing;
        } else {
          commonGroupId = String(i + 1);
        }
      } else {
        commonGroupId = String(i + 1);
      }
      
      console.log(`\nGroup ${i + 1} (${component.length} products) -> ID: ${commonGroupId}`);
      
      for (const product of component) {
        if (product.ml_group_id !== commonGroupId) {
          await connection.execute(`
            UPDATE tomorrow_ai_product_master 
            SET ml_group_id = ? 
            WHERE product_id = ?
          `, [commonGroupId, product.product_id]);
          console.log(`  Updated: ${product.name} (${product.ml_group_id || 'NULL'} -> ${commonGroupId})`);
          updatedCount++;
        }
      }
    }
    
    console.log(`\n✅ Updated ${updatedCount} products with common numeric ML group IDs`);
    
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

fixMLGroupIdsByTarget();
