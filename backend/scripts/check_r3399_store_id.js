 const mysql = require('mysql2/promise');

async function checkR3399StoreId() {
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
    console.log('Checking R3399 user...');

    // Check current state of R3399
    const [users] = await connection.execute(
      'SELECT id, username, store_id, role FROM users WHERE username = ?',
      ['R3399']
    );

    if (users.length === 0) {
      console.log('R3399 user not found');
    } else {
      console.log('Current R3399 state:', users[0]);
    }

    // Check all users and their store_ids
    const [allUsers] = await connection.execute(
      'SELECT id, username, store_id, role FROM users ORDER BY username'
    );

    console.log('\nAll users in database:');
    allUsers.forEach(user => {
      console.log(`- ${user.username}: store_id=${user.store_id}, role=${user.role}`);
    });

    // Check credit notes store_id distribution
    const [creditNotes] = await connection.execute(
      'SELECT store_id, COUNT(*) as count FROM credit_notes GROUP BY store_id'
    );
    console.log('\nCredit notes by store_id:');
    creditNotes.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records`);
    });

    // Check sales store_id distribution
    const [sales] = await connection.execute(
      'SELECT store_id, COUNT(*) as count FROM sales GROUP BY store_id'
    );
    console.log('\nSales by store_id:');
    sales.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records`);
    });

  } catch (error) {
    console.error('Error checking R3399 store_id on deployed database:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

checkR3399StoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
