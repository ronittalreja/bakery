// 007 - Operational/support tables previously created lazily:
//   device_tokens        (routes/auth.js — trusted-device login tokens)
//   store_wa_credits     (utils/waCredits.js — monthly WhatsApp credits)
//   store_email_sync*    (jobs/storeEmailSync.js — Gmail sync state)
const db = require('../config/database');

async function up() {
  await db.execute(`CREATE TABLE IF NOT EXISTS device_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_username (username),
    INDEX idx_hash (token_hash)
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS store_wa_credits (
    store_id INT PRIMARY KEY,
    balance INT NOT NULL DEFAULT 100,
    allocated INT NOT NULL DEFAULT 100,
    total_added INT NOT NULL DEFAULT 0,
    last_month CHAR(7) NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.execute(`CREATE TABLE IF NOT EXISTS store_email_sync (
    store_id INT PRIMARY KEY,
    history_id VARCHAR(50) DEFAULT NULL,
    last_sync_at TIMESTAMP NULL DEFAULT NULL,
    seen_ids JSON DEFAULT NULL,
    status VARCHAR(20) DEFAULT 'idle',
    emails_processed INT DEFAULT 0,
    files_uploaded INT DEFAULT 0,
    last_error TEXT DEFAULT NULL,
    inv_uploaded INT DEFAULT 0,
    crdr_uploaded INT DEFAULT 0,
    ros_uploaded INT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.execute(`CREATE TABLE IF NOT EXISTS store_email_sync_daily (
    store_id INT NOT NULL,
    day CHAR(10) NOT NULL,
    emails INT DEFAULT 0,
    uploaded INT DEFAULT 0,
    inv INT DEFAULT 0,
    crdr INT DEFAULT 0,
    ros INT DEFAULT 0,
    PRIMARY KEY (store_id, day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // Per-type upload counters for installs created before they existed
  for (const col of ['inv_uploaded', 'crdr_uploaded', 'ros_uploaded']) {
    try {
      await db.execute(`ALTER TABLE store_email_sync ADD COLUMN ${col} INT DEFAULT 0`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }

  console.log('[migrations] 007_ops_tables complete');
}

module.exports = { name: 'ops_tables', up };
