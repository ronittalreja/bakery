const db = require('../config/database');

async function verifyR3310() {
  try {
    console.log('=== VERIFYING R3310 STORE ASSIGNMENT ===\n');

    // Check R3310 user
    const [r3310Users] = await db.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3310']
    );
    console.log('R3310 User:', r3310Users[0]);

    // Check R3309 user
    const [r3309Users] = await db.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3309']
    );
    console.log('R3309 User:', r3309Users[0]);

    // Check both stores
    const [stores] = await db.execute(
      'SELECT id, store_code, store_name, status FROM stores WHERE id IN (?, ?)',
      [r3310Users[0]?.store_id, r3309Users[0]?.store_id]
    );
    console.log('\nStores:', stores);

    // Check invoices for both stores
    const [r3310Invoices] = await db.execute(
      'SELECT COUNT(*) as count FROM invoices WHERE store_id = ?',
      [r3310Users[0]?.store_id]
    );
    const [r3309Invoices] = await db.execute(
      'SELECT COUNT(*) as count FROM invoices WHERE store_id = ?',
      [r3309Users[0]?.store_id]
    );
    console.log('\nR3310 Store Invoices:', r3310Invoices[0].count);
    console.log('R3309 Store Invoices:', r3309Invoices[0].count);

    // Check if R3310 has any invoices in R3309's store (should be 0)
    const [crossStore] = await db.execute(
      'SELECT COUNT(*) as count FROM invoices WHERE store_id = ? AND created_by = ?',
      [r3309Users[0]?.store_id, r3310Users[0]?.id]
    );
    console.log('\nR3310 invoices in R3309 store (should be 0):', crossStore[0].count);

    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

verifyR3310();
