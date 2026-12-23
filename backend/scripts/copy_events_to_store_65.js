const mysql = require('mysql2/promise');

async function copyEventsToStore65() {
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

    // Get all events from store_id=1
    const [events] = await connection.execute(`
      SELECT event_name, event_type, event_date, year, description, is_fixed_date, status
      FROM tomorrow_ai_events
      WHERE store_id = 1
    `);

    console.log(`Found ${events.length} events in store_id=1`);

    // Insert these events for store_id=65
    let insertedCount = 0;
    for (const event of events) {
      try {
        await connection.execute(`
          INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, is_fixed_date, status, store_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          event.event_name,
          event.event_type,
          event.event_date,
          event.year,
          event.description,
          event.is_fixed_date,
          event.status,
          65
        ]);
        insertedCount++;
      } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
          console.log(`Event ${event.event_name} ${event.year} already exists for store_id=65, skipping`);
        } else {
          throw error;
        }
      }
    }

    console.log(`✓ Successfully inserted ${insertedCount} events for store_id=65`);

    // Verify the copy
    const [store65Events] = await connection.execute(`
      SELECT COUNT(*) as count
      FROM tomorrow_ai_events
      WHERE store_id = 65
    `);

    console.log(`✓ Store 65 now has ${store65Events[0].count} events`);

  } catch (error) {
    console.error('Error:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

copyEventsToStore65()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
