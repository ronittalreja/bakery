const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

async function fixDeployedUsers() {
  let connection;
  try {
    console.log('=== FIXING DEPLOYED USERS ===\n');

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

    // Check existing stores
    const [stores] = await connection.execute('SELECT id, store_code, store_name FROM stores');
    console.log('=== EXISTING STORES ===');
    console.log(stores);

    // Check if store_id=2 exists (R3310)
    const r3310Store = stores.find(s => s.store_code === 'R3310');
    let storeId = r3310Store ? r3310Store.id : null;

    if (!storeId) {
      // Create R3310 store
      const [result] = await connection.execute(
        'INSERT INTO stores (store_code, store_name, status) VALUES (?, ?, ?)',
        ['R3310', 'R3310 Bakery', 'active']
      );
      storeId = result.insertId;
      console.log('\n✓ Created R3310 store with ID:', storeId);
    } else {
      console.log('\n✓ R3310 store exists with ID:', storeId);
    }

    // Update R3310 user with correct store_id
    await connection.execute(
      'UPDATE users SET store_id = ?, role = ? WHERE username = ?',
      [storeId, 'store_manager', 'R3310']
    );
    console.log('✓ R3310 user updated with store_id:', storeId);

    // Check if developer user exists
    const [devUsers] = await connection.execute(
      'SELECT id, username FROM users WHERE username = ?',
      ['developer']
    );

    if (devUsers.length === 0) {
      // Create developer user
      const devPassword = 'developer123';
      const devHashed = await bcrypt.hash(devPassword, 10);
      await connection.execute(
        'INSERT INTO users (username, password, store_id, role) VALUES (?, ?, ?, ?)',
        ['developer', devHashed, 1, 'super_admin']
      );
      console.log('✓ Developer user created with store_id: 1');
    } else {
      // Reset developer password
      const devPassword = 'developer123';
      const devHashed = await bcrypt.hash(devPassword, 10);
      await connection.execute(
        'UPDATE users SET password = ?, role = ? WHERE username = ?',
        [devHashed, 'super_admin', 'developer']
      );
      console.log('✓ Developer user updated');
    }

    // Verify users
    const [users] = await connection.execute(
      'SELECT id, username, store_id, role FROM users WHERE username IN (?, ?)',
      ['R3310', 'developer']
    );
    console.log('\n=== FINAL USER STATE ===');
    console.log(users);

    await connection.end();
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    if (connection) await connection.end();
    process.exit(1);
  }
}

fixDeployedUsers();
