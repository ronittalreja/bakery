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

async function checkEventsColumnType() {
  try {
    console.log('=== CHECKING EVENTS TABLE COLUMN TYPE ===\n');
    
    const [structure] = await pool.execute(`
      DESCRIBE tomorrow_ai_events
    `);
    
    console.log('Current table structure:');
    console.table(structure);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkEventsColumnType();
