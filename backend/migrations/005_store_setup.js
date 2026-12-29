// 005 - Store Setup wizard tables (store_setups, store_setup_tasks,
// store_setup_item_log) + their incremental columns.
// Reuses the canonical DDL in database/migrations/003_store_setup.sql —
// same file the lazy ensureSetupTables() reads at request time.
const fs = require('fs');
const path = require('path');
const db = require('../config/database');

async function up() {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'database', 'migrations', '003_store_setup.sql'),
    'utf8'
  );
  const noComments = sql
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
  for (const stmt of noComments.split(';').map((s) => s.trim()).filter(Boolean)) {
    await db.execute(stmt);
  }

  const addColumn = async (table, col) => {
    try {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col}`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  };

  await addColumn('store_setups', 'sender_email VARCHAR(255) DEFAULT NULL AFTER gmail_address');
  await addColumn('store_setups', 'extra_senders JSON DEFAULT NULL AFTER sender_email');
  await addColumn('store_setups', `run_kind VARCHAR(20) NOT NULL DEFAULT 'import'`);
  // Non-inbox backfill runs are extra setups per store — drop the
  // one-setup-per-store unique key (ignored if already gone).
  try {
    await db.execute('ALTER TABLE store_setups DROP INDEX uq_setup_store');
  } catch (e) {
    if (e.code !== 'ER_CANT_DROP_FIELD_OR_KEY') throw e;
  }
  await addColumn('store_setup_tasks', 'failed_message_ids MEDIUMTEXT DEFAULT NULL AFTER skipped_count');
  for (const col of [
    'retry_ids MEDIUMTEXT DEFAULT NULL',
    'retry_pos INT NOT NULL DEFAULT 0',
    'retry_done INT NOT NULL DEFAULT 0',
    'retry_total INT NOT NULL DEFAULT 0',
  ]) {
    await addColumn('store_setup_tasks', col);
  }

  await db.execute(`CREATE TABLE IF NOT EXISTS store_setup_item_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    setup_id INT NOT NULL,
    task_id INT NOT NULL,
    message_id VARCHAR(255) NOT NULL,
    filename VARCHAR(500) DEFAULT NULL,
    status VARCHAR(20) NOT NULL,
    detail TEXT DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_setup (setup_id),
    INDEX idx_task (task_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  console.log('[migrations] 005_store_setup complete');
}

module.exports = { name: 'store_setup', up };
