const mysql = require('mysql2/promise');

async function fixR3309Deployed() {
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
    console.log('Checking R3309 user...');

    // Check current state of R3309
    const [users] = await connection.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3309']
    );

    if (users.length === 0) {
      console.log('R3309 user not found');
      return;
    }

    console.log('Current R3309 state:', users[0]);

    // Update R3309 to have store_id = 1 (original store)
    await connection.execute(
      'UPDATE users SET store_id = ? WHERE username = ?',
      [1, 'R3309']
    );

    console.log('Updated R3309 store_id to 1');
    console.log('✓ R3309 store_id fixed successfully on deployed database');

  } catch (error) {
    console.error('Error fixing R3309 store_id on deployed database:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

fixR3309Deployed()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
