const db = require('../config/database');

async function fixMLGroups() {
  try {
    console.log('=== FIXING ML GROUP IDs ===\n');
    
    // Get all approved DISPLAY products
    const [products] = await db.execute(`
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
    
    // Ask for confirmation
    console.log('\n=== PROPOSED CHANGES ===');
    console.log('This will update ml_group_id for products to group them by base name.');
    console.log('Products with same base name will get the same ml_group_id.');
    
    // Update ml_group_id for each group
    let updatedCount = 0;
    
    for (const [baseName, prods] of Object.entries(productGroups)) {
      // Use base name as ml_group_id (sanitize)
      const mlGroupId = baseName.replace(/[^A-Z0-9_]/g, '_');
      
      for (const product of prods) {
        // Only update if different
        if (product.ml_group_id !== mlGroupId) {
          await db.execute(`
            UPDATE tomorrow_ai_product_master 
            SET ml_group_id = ? 
            WHERE product_id = ?
          `, [mlGroupId, product.product_id]);
          updatedCount++;
        }
      }
    }
    
    console.log(`\n✅ Updated ${updatedCount} products with new ml_group_id`);
    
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
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

fixMLGroups();
