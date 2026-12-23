const db = require('../config/database');

async function checkDuplicates() {
  try {
    console.log('=== CHECKING FOR DUPLICATES IN DAILY SALES ===\n');
    
    // Check for duplicate ml_group_id + sale_date combinations
    const [duplicates] = await db.execute(`
      SELECT sale_date, ml_group_id, COUNT(*) as count, SUM(actual_sales) as total_sales
      FROM tomorrow_ai_daily_sales
      GROUP BY sale_date, ml_group_id
      HAVING COUNT(*) > 1
      ORDER BY count DESC
      LIMIT 20
    `);
    
    console.log(`Found ${duplicates.length} duplicate (ml_group_id + sale_date) combinations`);
    if (duplicates.length > 0) {
      console.table(duplicates);
      
      // Show sample records for first duplicate
      if (duplicates.length > 0) {
        const first = duplicates[0];
        const [sample] = await db.execute(`
          SELECT * FROM tomorrow_ai_daily_sales 
          WHERE sale_date = ? AND ml_group_id = ?
        `, [first.sale_date, first.ml_group_id]);
        console.log('\nSample duplicate records:');
        console.table(sample);
      }
    } else {
      console.log('✅ No duplicates found');
    }
    
    // Check total records
    const [total] = await db.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`\nTotal records: ${total[0].total}`);
    
    // Check unique combinations
    const [unique] = await db.execute(`
      SELECT COUNT(DISTINCT CONCAT(sale_date, '_', ml_group_id)) as unique_combos 
      FROM tomorrow_ai_daily_sales
    `);
    console.log(`Unique (sale_date + ml_group_id) combinations: ${unique[0].unique_combos}`);
    
    if (total[0].total !== unique[0].unique_combos) {
      console.log(`⚠️  MISMATCH: ${total[0].total} records but only ${unique[0].unique_combos} unique combinations`);
    }
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkDuplicates();
