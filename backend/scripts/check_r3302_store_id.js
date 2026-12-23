const mysql = require('mysql2/promise');

async function checkR3302StoreId() {
  let connection;
  try {
    connection = await mysql.createConnection({
      host: 'mysql-monginis-monginis.b.aivencloud.com',
      user: 'avnadmin',
      password: process.env.AIVEN_MONGINIS_DB_PASSWORD,
      database: 'defaultdb',
      port: 25841,
      ssl: {
        rejectUnauthorized: false
      }
    });

    console.log('Connected to deployed database');
    console.log('Checking R3302 user...');

    // Check current state of R3302
    const [users] = await connection.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3302']
    );

    if (users.length === 0) {
      console.log('R3302 user not found');
      return;
    }

    console.log('Current R3302 state:', users[0]);

    // Check all users and their store_ids
    const [allUsers] = await connection.execute(
      'SELECT id, username, store_id, role FROM users ORDER BY username'
    );

    console.log('\nAll users in database:');
    allUsers.forEach(user => {
      console.log(`- ${user.username}: store_id=${user.store_id}, role=${user.role}`);
    });

  } catch (error) {
    console.error('Error checking R3302 store_id on deployed database:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

checkR3302StoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
