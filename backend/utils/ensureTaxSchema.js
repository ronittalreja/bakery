const logger = require('../utils/logger').createLogger('ensureTaxSchema');
// Idempotent schema ensures for the taxation feature.
// Additive only (new columns/tables) — safe on any environment.
// Runs once at startup; failures are logged, never fatal.

const db = require('../config/database');

const safe = async (sql) => {
  try { await db.execute(sql); } catch (e) {
    if (!['ER_DUP_FIELDNAME', 'ER_DUP_KEYNAME', 'ER_TABLE_EXISTS_ERROR'].includes(e.code)) {
      logger.warn('[ensureTaxSchema]', e.code || '', e.message);
    }
  }
};

const ensureTaxSchema = async () => {
  await safe('ALTER TABLE invoice_items ADD COLUMN taxable_value DECIMAL(12,2) NULL');
  await safe('ALTER TABLE invoice_items ADD COLUMN gst_rate DECIMAL(5,2) NULL');
  await safe('ALTER TABLE invoice_items ADD COLUMN gst_amount DECIMAL(12,2) NULL');
  await safe('ALTER TABLE invoice_items ADD COLUMN discount DECIMAL(12,2) NULL');
  await safe('ALTER TABLE invoices ADD COLUMN tax_summary JSON NULL');
  await safe('ALTER TABLE products ADD COLUMN gst_rate DECIMAL(5,2) NULL');
  await safe('ALTER TABLE sale_items ADD COLUMN gst_rate DECIMAL(5,2) NULL');
  await safe(`CREATE TABLE IF NOT EXISTS product_gst_history (
    id INT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NULL,
    product_id INT NULL,
    item_code VARCHAR(50) NULL,
    item_name VARCHAR(255) NULL,
    old_gst_rate DECIMAL(5,2) NULL,
    new_gst_rate DECIMAL(5,2) NULL,
    effective_date DATE NULL,
    invoice_id INT NULL,
    invoice_number VARCHAR(100) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  logger.debug('[ensureTaxSchema] taxation columns/tables ready');
};

module.exports = { ensureTaxSchema };
