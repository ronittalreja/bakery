const mysql = require('mysql2/promise');

async function checkDataStoreIds() {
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

    // Check sales data store_id distribution
    const [sales] = await connection.execute(
      'SELECT store_id, COUNT(*) as count, SUM(total_amount) as total FROM sales GROUP BY store_id'
    );
    console.log('\nSales data by store_id:');
    sales.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records, total ₹${row.total}`);
    });

    // Check credit notes store_id distribution
    const [creditNotes] = await connection.execute(
      'SELECT store_id, COUNT(*) as count FROM credit_notes GROUP BY store_id'
    );
    console.log('\nCredit notes by store_id:');
    creditNotes.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records`);
    });

    // Check returns store_id distribution
    const [returns] = await connection.execute(
      'SELECT store_id, COUNT(*) as count FROM returns GROUP BY store_id'
    );
    console.log('\nReturns by store_id:');
    returns.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records`);
    });

    // Check invoices store_id distribution
    const [invoices] = await connection.execute(
      'SELECT store_id, COUNT(*) as count FROM invoices GROUP BY store_id'
    );
    console.log('\nInvoices by store_id:');
    invoices.forEach(row => {
      console.log(`- store_id=${row.store_id}: ${row.count} records`);
    });

    // Check if any records have NULL store_id
    const [nullSales] = await connection.execute('SELECT COUNT(*) as count FROM sales WHERE store_id IS NULL');
    const [nullCreditNotes] = await connection.execute('SELECT COUNT(*) as count FROM credit_notes WHERE store_id IS NULL');
    const [nullReturns] = await connection.execute('SELECT COUNT(*) as count FROM returns WHERE store_id IS NULL');
    const [nullInvoices] = await connection.execute('SELECT COUNT(*) as count FROM invoices WHERE store_id IS NULL');

    console.log('\nRecords with NULL store_id:');
    console.log(`- Sales: ${nullSales[0].count}`);
    console.log(`- Credit Notes: ${nullCreditNotes[0].count}`);
    console.log(`- Returns: ${nullReturns[0].count}`);
    console.log(`- Invoices: ${nullInvoices[0].count}`);

  } catch (error) {
    console.error('Error checking data store_ids:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

checkDataStoreIds()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
