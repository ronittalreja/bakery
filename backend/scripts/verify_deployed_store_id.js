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

async function verifyDeployedStoreId() {
  try {
    console.log('=== VERIFYING DEPLOYED DATABASE HAS store_id ===\n');

    const [creditNotes] = await pool.execute('DESCRIBE credit_notes');
    const hasStoreId = creditNotes.some(col => col.Field === 'store_id');
    console.log(`credit_notes has store_id: ${hasStoreId}`);

    if (hasStoreId) {
      const [count] = await pool.execute('SELECT COUNT(*) as count FROM credit_notes WHERE store_id = 20');
      console.log(`Credit notes with store_id=20: ${count[0].count}`);
    }

    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

verifyDeployedStoreId();
