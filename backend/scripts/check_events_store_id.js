const mysql = require('mysql2/promise');

async function checkEventsStoreId() {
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

    // Check events by store_id
    const [events] = await connection.execute(`
      SELECT id, event_name, event_type, event_date, year, store_id, status
      FROM tomorrow_ai_events
      ORDER BY store_id, event_date ASC
    `);

    console.log('\n=== All Events in Database ===');
    console.table(events);

    // Count events by store_id
    const [counts] = await connection.execute(`
      SELECT store_id, COUNT(*) as event_count
      FROM tomorrow_ai_events
      GROUP BY store_id
    `);

    console.log('\n=== Event Count by Store ID ===');
    console.table(counts);

  } catch (error) {
    console.error('Error:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

checkEventsStoreId()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
