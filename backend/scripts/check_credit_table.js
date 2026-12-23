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

async function checkCreditTable() {
  try {
    console.log('=== CHECKING CREDIT NOTE TABLES ===\n');
    
    // Get all tables
    const [tables] = await pool.execute(`
      SHOW TABLES LIKE '%credit%'
    `);
    
    console.log('Tables with "credit":');
    console.table(tables);
    
    // Check credit_notes structure
    const [creditNotes] = await pool.execute(`
      DESCRIBE credit_notes
    `);
    
    console.log('\nCredit notes structure:');
    console.table(creditNotes);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkCreditTable();
