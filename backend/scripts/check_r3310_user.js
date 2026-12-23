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

async function checkR3310User() {
  try {
    console.log('=== CHECKING R3310 USER ===\n');
    
    // Check R3310 user
    const [users] = await pool.execute('SELECT id, username, role, store_id FROM users WHERE username = ?', ['R3310']);
    console.log('R3310 user:');
    console.table(users);
    
    // Check R3310 store
    const [stores] = await pool.execute('SELECT id, store_code, store_name FROM stores WHERE store_code = ?', ['R3310']);
    console.log('\nR3310 store:');
    console.table(stores);
    
    // Check R3309 user
    const [r3309Users] = await pool.execute('SELECT id, username, role, store_id FROM users WHERE username = ?', ['R3309']);
    console.log('\nR3309 user:');
    console.table(r3309Users);
    
    // Check R3309 store
    const [r3309Stores] = await pool.execute('SELECT id, store_code, store_name FROM stores WHERE store_code = ?', ['R3309']);
    console.log('\nR3309 store:');
    console.table(r3309Stores);
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

checkR3310User();
