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

async function addEventStatusColumn() {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    console.log('Adding status column to tomorrow_ai_events table on deployed database...');

    await connection.execute(`
      ALTER TABLE tomorrow_ai_events
      ADD COLUMN status ENUM('pending', 'approved', 'rejected') DEFAULT 'pending'
    `);

    console.log('✅ Column added successfully');

    // Update existing events to approved
    console.log('Updating existing events to approved status...');
    await connection.execute(`
      UPDATE tomorrow_ai_events
      SET status = 'approved'
      WHERE status = 'pending'
    `);

    console.log('✅ Existing events marked as approved');

    await connection.commit();

    // Verify
    const [events] = await connection.execute('SELECT event_name, year, status FROM tomorrow_ai_events LIMIT 10');
    console.log('\nSample events:');
    console.table(events);

    process.exit(0);
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    if (error.code === 'ER_DUP_FIELDNAME') {
      console.log('Column already exists, skipping...');
      process.exit(0);
    }
    console.error('Error:', error);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

addEventStatusColumn();
