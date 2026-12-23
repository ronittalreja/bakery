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

async function fixDailySalesDates() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('=== FIXING DAILY SALES DATE FORMAT ===\n');
    
    // Disable foreign key checks temporarily
    await connection.execute('SET FOREIGN_KEY_CHECKS = 0');
    console.log('Disabled foreign key checks');
    
    // Get all records with their current dates
    const [records] = await connection.execute(`
      SELECT id, sale_date
      FROM tomorrow_ai_daily_sales
    `);
    
    console.log(`Found ${records.length} records to update`);
    
    // Update each record to extract just the date part (YYYY-MM-DD)
    let updatedCount = 0;
    const startTime = Date.now();
    
    for (const record of records) {
      const currentDate = record.sale_date;
      let newDate;
      
      if (typeof currentDate === 'string') {
        // Extract YYYY-MM-DD from the ISO string
        newDate = currentDate.split('T')[0];
      } else if (currentDate instanceof Date) {
        newDate = currentDate.toISOString().split('T')[0];
      } else {
        continue;
      }
      
      await connection.execute(`
        UPDATE tomorrow_ai_daily_sales
        SET sale_date = ?
        WHERE id = ?
      `, [newDate, record.id]);
      
      updatedCount++;
      
      if (updatedCount % 5000 === 0) {
        const elapsed = (Date.now() - startTime) / 1000;
        const remaining = (elapsed / updatedCount) * (records.length - updatedCount);
        console.log(`  Progress: ${updatedCount}/${records.length} (${Math.round(updatedCount/records.length*100)}%) - Elapsed: ${Math.round(elapsed)}s, ETA: ${Math.round(remaining)}s`);
      }
    }
    
    const totalTime = (Date.now() - startTime) / 1000;
    console.log(`✅ Updated ${updatedCount} records in ${Math.round(totalTime)}s`);
    
    // Re-enable foreign key checks
    await connection.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('Re-enabled foreign key checks');
    
    await connection.commit();
    
    // Verify
    const [afterUpdate] = await pool.execute(`
      SELECT sale_date, actual_sales
      FROM tomorrow_ai_daily_sales
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    
    console.log('\nSample dates after fix:');
    console.table(afterUpdate);
    
    // Check November dates
    const [novemberDates] = await pool.execute(`
      SELECT sale_date, COUNT(*) as count
      FROM tomorrow_ai_daily_sales
      WHERE sale_date LIKE '%-11-%'
      GROUP BY sale_date
      ORDER BY sale_date DESC
      LIMIT 10
    `);
    
    console.log('\nNovember dates after fix:');
    console.table(novemberDates);
    
    console.log('\n✅ DATE FORMAT FIX COMPLETED SUCCESSFULLY');
    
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

fixDailySalesDates();
