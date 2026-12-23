// 010 - presence_sessions: DB-backed live-presence store.
// Required for cluster mode — heartbeats land on random workers, so an
// in-memory map would only ever see ~1/N of live devices. Also survives
// restarts (entries age out by last_seen instead of vanishing).
const db = require('../config/database');

async function up() {
  await db.execute(`CREATE TABLE IF NOT EXISTS presence_sessions (
    session_key VARCHAR(160) PRIMARY KEY,
    user_id INT NOT NULL,
    username VARCHAR(100) NULL,
    role VARCHAR(50) NULL,
    store_id INT NULL,
    device_key VARCHAR(64) NULL,
    label VARCHAR(100) NULL,
    last_seen BIGINT NOT NULL,
    INDEX idx_presence_last_seen (last_seen)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  console.log('[migrations] 010_presence complete');
}

module.exports = { name: 'presence', up };
