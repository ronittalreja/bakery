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

async function checkInvoiceNovember14() {
  try {
    console.log('=== CHECKING INVOICE DATA FOR NOVEMBER 14 ===\n');
    
    const years = [2023, 2024, 2025];
    
    for (const year of years) {
      const date = `${year}-11-14`;
      const dayBefore = `${year}-11-13`;
      
      console.log(`\n=== Year ${year} ===`);
      console.log(`Checking invoices for: ${dayBefore} and ${date}`);
      
      // Check invoices for these dates
      const [invoices] = await pool.execute(`
        SELECT 
          DATE(i.invoice_date) as sale_date,
          ii.item_name,
          SUM(ii.qty) as total_qty
        FROM invoices i
        JOIN invoice_items ii ON i.id = ii.invoice_id
        WHERE DATE(i.invoice_date) IN (?, ?)
        GROUP BY DATE(i.invoice_date), ii.item_name
        ORDER BY sale_date, total_qty DESC
        LIMIT 20
      `, [dayBefore, date]);
      
      console.log(`\nTop 20 items by quantity:`);
      console.table(invoices);
      
      // Check total invoices
      const [total] = await pool.execute(`
        SELECT 
          DATE(i.invoice_date) as sale_date,
          COUNT(DISTINCT i.id) as invoice_count,
          SUM(ii.qty) as total_qty
        FROM invoices i
        JOIN invoice_items ii ON i.id = ii.invoice_id
        WHERE DATE(i.invoice_date) IN (?, ?)
        GROUP BY DATE(i.invoice_date)
      `, [dayBefore, date]);
      
      console.log(`\nInvoice summary:`);
      console.table(total);
    }
    
    // Check specific products that showed no data
    console.log('\n=== CHECKING SPECIFIC PRODUCTS ===');
    
    const sampleProducts = ['ALMOND DUTCH VEG PASTRY', 'BLACK FOREST VEG PASTRY', 'DEVILS DELITE VEG PASTRY'];
    
    for (const productName of sampleProducts) {
      console.log(`\n${productName}:`);
      
      for (const year of years) {
        const date = `${year}-11-14`;
        const dayBefore = `${year}-11-13`;
        
        const [sales] = await pool.execute(`
          SELECT 
            DATE(i.invoice_date) as sale_date,
            SUM(ii.qty) as total_qty
          FROM invoices i
          JOIN invoice_items ii ON i.id = ii.invoice_id
          WHERE ii.item_name = ? AND DATE(i.invoice_date) IN (?, ?)
          GROUP BY DATE(i.invoice_date)
        `, [productName, dayBefore, date]);
        
        console.log(`  ${year}: ${JSON.stringify(sales)}`);
      }
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoiceNovember14();
