// Versioned migration runner.
// Applies backend/migrations/NNN_name.js files in order, once each,
// tracked in the `schema_migrations` table. Every migration must be
// idempotent-safe for databases that already have the objects it creates
// (all use CREATE TABLE IF NOT EXISTS / INFORMATION_SCHEMA guards).
const fs = require('fs');
const path = require('path');
const db = require('../config/database');

const MIGRATIONS_DIR = __dirname;

async function run() {
  // Advisory lock so concurrent app instances don't race migrations.
  const [lock] = await db.execute(`SELECT GET_LOCK('schema_migrations', 30) AS l`);
  if (!lock[0].l) {
    console.warn('[migrations] could not acquire lock, skipping');
    return;
  }
  try {
    await runLocked();
  } finally {
    await db.execute(`SELECT RELEASE_LOCK('schema_migrations')`).catch(() => {});
  }
}

async function runLocked() {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(64) NOT NULL PRIMARY KEY,
      name VARCHAR(255) DEFAULT NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  const [rows] = await db.execute('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.version));

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_.*\.js$/.test(f))
    .sort();

  for (const file of files) {
    const version = file.replace(/\.js$/, '');
    if (applied.has(version)) continue;

    const migration = require(path.join(MIGRATIONS_DIR, file));
    try {
      await migration.up(db);
      await db.execute(
        'INSERT INTO schema_migrations (version, name) VALUES (?, ?)',
        [version, migration.name || version]
      );
      console.log(`[migrations] applied ${version}`);
    } catch (e) {
      // Match previous boot behaviour: warn and keep serving, but do NOT
      // record the version so it is retried on next boot.
      console.error(`[migrations] ${version} FAILED:`, e.message);
    }
  }
}

module.exports = { run };
