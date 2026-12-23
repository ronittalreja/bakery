const db = require('../config/database');

async function fixR3309StoreId() {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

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

    await connection.commit();
    console.log('✓ R3309 store_id fixed successfully');

  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error fixing R3309 store_id:', error);
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

fixR3309StoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
