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

async function checkInvoiceItemNames() {
  try {
    console.log('=== CHECKING INVOICE ITEM NAMES ===\n');
    
    // Get sample invoice items
    const [invoiceItems] = await pool.execute(`
      SELECT item_name, COUNT(*) as count
      FROM invoice_items
      GROUP BY item_name
      LIMIT 20
    `);
    
    console.log('Sample invoice item names:');
    console.table(invoiceItems);
    
    // Get product master names
    const [products] = await pool.execute(`
      SELECT product_id, name
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND mapping_status = 'approved'
      LIMIT 20
    `);
    
    console.log('\nSample product master names:');
    console.table(products);
    
    // Check if invoice item names match product names
    const [matching] = await pool.execute(`
      SELECT COUNT(*) as count
      FROM invoice_items ii
      JOIN tomorrow_ai_product_master pm ON ii.item_name = pm.name
      WHERE pm.item_type = 'DISPLAY' AND pm.mapping_status = 'approved'
    `);
    
    console.log(`\nInvoice items matching product names: ${matching[0].count}`);
    
    // Check if invoice item names match product IDs
    const [matchingIds] = await pool.execute(`
      SELECT COUNT(*) as count
      FROM invoice_items ii
      JOIN tomorrow_ai_product_master pm ON ii.item_name = pm.product_id
      WHERE pm.item_type = 'DISPLAY' AND pm.mapping_status = 'approved'
    `);
    
    console.log(`Invoice items matching product IDs: ${matchingIds[0].count}`);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoiceItemNames();
