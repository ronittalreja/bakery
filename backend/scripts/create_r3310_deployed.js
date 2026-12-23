const db = require('../config/database');
const bcrypt = require('bcrypt');

async function createR3310() {
  try {
    console.log('=== CREATING R3310 STORE AND USER ===\n');

    // Hash password for R3310
    const password = 'R3310';
    const hashedPassword = await bcrypt.hash(password, 10);
    console.log('✓ Password hashed');

    // Check if R3310 store already exists
    const [existingStores] = await db.execute(
      'SELECT id FROM stores WHERE store_code = ?',
      ['R3310']
    );

    let storeId;
    if (existingStores.length > 0) {
      storeId = existingStores[0].id;
      console.log('✓ R3310 store already exists (ID:', storeId, ')');
    } else {
      // Create R3310 store
      const [storeResult] = await db.execute(
        'INSERT INTO stores (store_code, store_name, status) VALUES (?, ?, ?)',
        ['R3310', 'R3310 Bakery', 'active']
      );
      storeId = storeResult.insertId;
      console.log('✓ R3310 store created (ID:', storeId, ')');
    }

    // Check if R3310 user already exists
    const [existingUsers] = await db.execute(
      'SELECT id FROM users WHERE username = ?',
      ['R3310']
    );

    if (existingUsers.length > 0) {
      console.log('✓ R3310 user already exists (ID:', existingUsers[0].id, ')');
      
      // Update user with correct store_id and role
      await db.execute(
        'UPDATE users SET store_id = ?, role = ? WHERE username = ?',
        [storeId, 'store_manager', 'R3310']
      );
      console.log('✓ R3310 user updated with store_id:', storeId, 'and role: store_manager');
    } else {
      // Create R3310 user
      const [userResult] = await db.execute(
        'INSERT INTO users (username, password, store_id, role) VALUES (?, ?, ?, ?)',
        ['R3310', hashedPassword, storeId, 'store_manager']
      );
      console.log('✓ R3310 user created (ID:', userResult.insertId, ')');
      console.log('  Username: R3310');
      console.log('  Password: R3310');
      console.log('  Store ID:', storeId);
      console.log('  Role: store_manager');
    }

    // Verify the setup
    const [verifyUser] = await db.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3310']
    );
    const [verifyStore] = await db.execute(
      'SELECT id, store_code, store_name FROM stores WHERE id = ?',
      [storeId]
    );

    console.log('\n=== VERIFICATION ===');
    console.log('User:', verifyUser[0]);
    console.log('Store:', verifyStore[0]);

    console.log('\n✓ R3310 setup complete!');
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

createR3310();
