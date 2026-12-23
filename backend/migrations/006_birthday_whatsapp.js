// 006 - Birthday/anniversary feature schema.
// birthday_customers had NO create statement anywhere in the codebase
// (table existed only by manual creation) — this adds a proper
// CREATE IF NOT EXISTS matching the live schema, plus the lazy
// column ensures from birthdayController/storeController/storeSetupController,
// and the whatsapp_message_log table.
const crypto = require('crypto');
const db = require('../config/database');

async function addColumn(table, col) {
  try {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col}`);
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
}

async function up() {
  // ---- birthday_customers (schema mirrors the live table) ----
  await db.execute(`
    CREATE TABLE IF NOT EXISTS birthday_customers (
      id INT NOT NULL AUTO_INCREMENT,
      whatsapp_number VARCHAR(20) NOT NULL,
      loved_one_name VARCHAR(150) NOT NULL,
      opted_in_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      event_type ENUM('birthday','anniversary') NOT NULL DEFAULT 'birthday',
      partner_name VARCHAR(150) DEFAULT NULL,
      event_date DATE DEFAULT NULL,
      store_id INT DEFAULT NULL,
      celebration_month TINYINT DEFAULT NULL,
      celebration_day TINYINT DEFAULT NULL,
      reminder_sent_at DATETIME DEFAULT NULL,
      last_message_sent_at DATETIME DEFAULT NULL,
      PRIMARY KEY (id),
      KEY idx_whatsapp_number (whatsapp_number),
      KEY idx_store (store_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Lazy column ensures previously in birthdayController.ensureCustomerColumns
  await addColumn('birthday_customers', 'celebration_month TINYINT NULL');
  await addColumn('birthday_customers', 'celebration_day TINYINT NULL');
  await addColumn('birthday_customers', 'reminder_sent_at DATETIME NULL');
  await addColumn('birthday_customers', 'last_message_sent_at DATETIME NULL');

  // Store link columns + birthday QR token (storeController/birthdayController)
  for (const col of ['zomato_link', 'swiggy_link', 'gmaps_link']) {
    await addColumn('stores', `${col} VARCHAR(500) NULL`);
  }
  await addColumn('stores', 'birthday_token VARCHAR(64) NULL');

  // Backfill tokens for stores created before the column existed
  const [missing] = await db.execute(
    `SELECT id FROM stores WHERE birthday_token IS NULL OR birthday_token = ''`
  );
  for (const row of missing) {
    await db.execute('UPDATE stores SET birthday_token = ? WHERE id = ?', [
      crypto.randomBytes(16).toString('hex'), row.id,
    ]);
  }

  // ---- WhatsApp message log ----
  await db.execute(`
    CREATE TABLE IF NOT EXISTS whatsapp_message_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      store_id INT NULL,
      birthday_customer_id INT NULL,
      recipient VARCHAR(20) NOT NULL,
      event_type VARCHAR(20) NULL,
      message_type VARCHAR(20) NULL,
      status VARCHAR(20) NOT NULL,
      wa_message_id VARCHAR(100) NULL,
      error TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_birthday_customer (birthday_customer_id),
      INDEX idx_store (store_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  console.log('[migrations] 006_birthday_whatsapp complete');
}

module.exports = { name: 'birthday_whatsapp', up };
