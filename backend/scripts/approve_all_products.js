const db = require('../config/database');

async function approveAllProducts() {
  try {
    console.log('Approving all products in product master...\n');
    
    // Update all products to approved status
    const [result] = await db.execute(`
      UPDATE tomorrow_ai_product_master 
      SET mapping_status = 'approved'
      WHERE mapping_status = 'pending'
    `);
    
    console.log(`✅ Approved ${result.affectedRows} products`);
    
    // Verify
    const [products] = await db.execute(`
      SELECT COUNT(*) as total, 
             SUM(CASE WHEN mapping_status = 'approved' THEN 1 ELSE 0 END) as approved,
             SUM(CASE WHEN mapping_status = 'pending' THEN 1 ELSE 0 END) as pending
      FROM tomorrow_ai_product_master
    `);
    console.log('\nProduct master stats:');
    console.table(products);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

approveAllProducts();
