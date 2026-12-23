const db = require('../config/database');

async function checkInvoiceYears() {
  try {
    console.log('Checking available invoice years in local database...\n');
    
    const [years] = await db.execute(`
      SELECT 
        YEAR(invoice_date) as year,
        COUNT(*) as count,
        MIN(invoice_date) as min_date,
        MAX(invoice_date) as max_date
      FROM invoices 
      WHERE invoice_date IS NOT NULL
      GROUP BY YEAR(invoice_date)
      ORDER BY year DESC
    `);
    
    console.log('Invoice data by year:');
    console.table(years);
    
    // Check credit notes too
    const [cnYears] = await db.execute(`
      SELECT 
        YEAR(return_date) as year,
        COUNT(*) as count
      FROM credit_notes 
      WHERE return_date IS NOT NULL
      GROUP BY YEAR(return_date)
      ORDER BY year DESC
    `);
    
    console.log('\nCredit note data by year:');
    console.table(cnYears);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkInvoiceYears();
