const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

async function resetPasswords() {
  let connection;
  try {
    console.log('=== CONNECTING TO DEPLOYED DATABASE ===\n');

    // DEPLOYED DATABASE CREDENTIALS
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

    console.log('✓ Connected to deployed database\n');

    // Reset R3310 password
    const r3310Password = 'R3310';
    const r3310Hashed = await bcrypt.hash(r3310Password, 10);
    await connection.execute(
      'UPDATE users SET password = ? WHERE username = ?',
      [r3310Hashed, 'R3310']
    );
    console.log('✓ R3310 password reset to: R3310');

    // Reset developer password
    const devPassword = 'developer123';
    const devHashed = await bcrypt.hash(devPassword, 10);
    await connection.execute(
      'UPDATE users SET password = ? WHERE username = ?',
      [devHashed, 'developer']
    );
    console.log('✓ Developer password reset to: developer123');

    // Verify users
    const [users] = await connection.execute(
      'SELECT id, username, store_id, role FROM users WHERE username IN (?, ?)',
      ['R3310', 'developer']
    );
    console.log('\n=== USERS ===');
    console.log(users);

    await connection.end();
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    if (connection) await connection.end();
    process.exit(1);
  }
}

resetPasswords();
