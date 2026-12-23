const db = require('../config/database');

async function checkMLGroups() {
  try {
    console.log('=== CHECKING ML GROUPS IN LOCAL DB ===\n');
    
    // Check if products have ml_group_id
    const [products] = await db.execute(`
      SELECT product_id, name, ml_group_id, mapping_status
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
      ORDER BY name
      LIMIT 30
    `);
    
    console.log('Sample products with ML group IDs:');
    console.table(products);
    
    // Check for products with NULL ml_group_id
    const [nullGroups] = await db.execute(`
      SELECT COUNT(*) as total FROM tomorrow_ai_product_master 
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved' AND ml_group_id IS NULL
    `);
    console.log(`\nProducts with NULL ml_group_id: ${nullGroups[0].total}`);
    
    // Check specific products that are showing separately
    const [almondProducts] = await db.execute(`
      SELECT product_id, name, ml_group_id
      FROM tomorrow_ai_product_master
      WHERE name LIKE '%ALMOND DUTCH%'
      ORDER BY name
    `);
    console.log('\nALMOND DUTCH products:');
    console.table(almondProducts);
    
    // Check unique ml_group_ids
    const [uniqueGroups] = await db.execute(`
      SELECT COUNT(DISTINCT ml_group_id) as total 
      FROM tomorrow_ai_product_master 
      WHERE ml_group_id IS NOT NULL
    `);
    console.log(`\nUnique ML group IDs: ${uniqueGroups[0].total}`);
    
    // Check total approved products
    const [totalApproved] = await db.execute(`
      SELECT COUNT(*) as total FROM tomorrow_ai_product_master 
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
    `);
    console.log(`Total approved DISPLAY products: ${totalApproved[0].total}`);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkMLGroups();
