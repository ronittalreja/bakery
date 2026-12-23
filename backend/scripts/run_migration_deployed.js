const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');

async function runMigration() {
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
      },
      multipleStatements: true
    });

    console.log('Connected to deployed database');

    // Read migration file
    const migrationPath = path.join(__dirname, '../database/migrations/001_add_multi_tenancy.sql');
    const migrationSQL = fs.readFileSync(migrationPath, 'utf8');

    console.log('Running migration...');

    // Execute migration
    await connection.query(migrationSQL);

    console.log('✓ Migration completed successfully');

  } catch (error) {
    console.error('Error running migration:', error);
    throw error;
  } finally {
    if (connection) connection.end();
  }
}

runMigration()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
