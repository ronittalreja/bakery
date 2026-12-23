const db = require('../config/database');

async function fixMLGroupIdsBidirectional() {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING ML GROUP IDS - BIDIRECTIONAL ALIAS GROUPS ===\n');
    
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
    
    // Build adjacency list: if product A has alias for B, then A and B are connected
    const adjacency = {};
    allProducts.forEach(p => {
      adjacency[p.product_id] = [];
    });
    
    aliases.forEach(alias => {
      const source = alias.source_id;
      const target = alias.target_id;
      
      // If source exists in product master, connect source and target
      if (productMap[source] && adjacency[source]) {
        adjacency[source].push(target);
      }
      if (productMap[target] && adjacency[target]) {
        adjacency[target].push(source);
      }
    });
    
    // Find connected components using BFS
    const visited = new Set();
    const components = [];
    
    for (const product of allProducts) {
      if (!visited.has(product.product_id)) {
        const component = [];
        const queue = [product.product_id];
        
        while (queue.length > 0) {
          const current = queue.shift();
          if (visited.has(current)) continue;
          
          visited.add(current);
          const productData = allProducts.find(p => p.product_id === current);
          if (productData) component.push(productData);
          
          const neighbors = adjacency[current] || [];
          neighbors.forEach(neighbor => {
            if (!visited.has(neighbor)) queue.push(neighbor);
          });
        }
        
        if (component.length > 0) {
          components.push(component);
        }
      }
    }
    
    console.log(`\nFound ${components.length} connected components`);
    
    // Show components with multiple products
    const multiProductComponents = components.filter(c => c.length > 1);
    console.log(`\nComponents with multiple products (${multiProductComponents.length}):`);
    
    multiProductComponents.forEach((component, idx) => {
      console.log(`\nComponent ${idx + 1}:`);
      component.forEach(p => {
        console.log(`  - ${p.name} (${p.product_id}) - ml_group: ${p.ml_group_id || 'NULL'}`);
      });
    });
    
    // Assign common numeric ML group IDs to each component
    console.log('\n=== ASSIGNING COMMON NUMERIC ML GROUP IDS ===');
    let updatedCount = 0;
    
    for (let i = 0; i < components.length; i++) {
      const component = components[i];
      
      // For single-product components, keep existing if it's numeric, otherwise assign new
      // For multi-product components, assign common numeric ID
      let commonGroupId;
      
      if (component.length === 1) {
        // Single product - keep existing if it's numeric, otherwise assign new
        const existing = component[0].ml_group_id;
        if (existing && /^\d+$/.test(existing)) {
          commonGroupId = existing;
        } else {
          commonGroupId = String(i + 1);
        }
      } else {
        // Multiple products - assign common numeric ID
        commonGroupId = String(i + 1);
      }
      
      console.log(`\nComponent ${i + 1} (${component.length} products) -> ID: ${commonGroupId}`);
      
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

fixMLGroupIdsBidirectional();
