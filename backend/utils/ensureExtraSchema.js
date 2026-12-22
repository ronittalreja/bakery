const db = require('../config/database');

/**
 * Idempotent schema ensure for the Extra Products module.
 * Safe to run on boot on every deploy — no-ops once tables exist.
 */
const ensureExtraSchema = async () => {
  const statements = [
    `CREATE TABLE IF NOT EXISTS extra_products (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      store_id BIGINT NOT NULL,
      name VARCHAR(255) NOT NULL,
      cost DECIMAL(12,2) NOT NULL DEFAULT 0,
      mrp DECIMAL(12,2) NOT NULL DEFAULT 0,
      stock_qty INT NOT NULL DEFAULT 0,
      image_url VARCHAR(500) DEFAULT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_extra_products_store (store_id),
      INDEX idx_extra_products_active (store_id, is_active)
    )`,
    `CREATE TABLE IF NOT EXISTS extra_product_stock (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      product_id BIGINT NOT NULL,
      store_id BIGINT NOT NULL,
      quantity INT NOT NULL DEFAULT 0,
      unit_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
      sale_price DECIMAL(12,2) NOT NULL DEFAULT 0,
      stock_date DATE NOT NULL,
      note VARCHAR(255) DEFAULT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_extra_stock_product (product_id),
      INDEX idx_extra_stock_store_date (store_id, stock_date)
    )`,
    `CREATE TABLE IF NOT EXISTS extra_sales (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      store_id BIGINT NOT NULL,
      sale_date DATETIME NOT NULL,
      payment_type VARCHAR(20) NOT NULL DEFAULT 'cash',
      customer_type VARCHAR(20) NOT NULL DEFAULT 'walk-in',
      discount DECIMAL(12,2) NOT NULL DEFAULT 0,
      gross_total DECIMAL(12,2) NOT NULL DEFAULT 0,
      net_total DECIMAL(12,2) NOT NULL DEFAULT 0,
      items_count INT NOT NULL DEFAULT 0,
      staff_id VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_extra_sales_store_date (store_id, sale_date)
    )`,
    `CREATE TABLE IF NOT EXISTS extra_sale_items (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      sale_id BIGINT NOT NULL,
      product_id BIGINT NOT NULL,
      name VARCHAR(255) NOT NULL,
      quantity INT NOT NULL DEFAULT 0,
      unit_price DECIMAL(12,2) NOT NULL DEFAULT 0,
      unit_cost DECIMAL(12,2) NULL,
      total_price DECIMAL(12,2) NOT NULL DEFAULT 0,
      INDEX idx_extra_sale_items_sale (sale_id)
    )`,
  ];
  for (const sql of statements) {
    await db.execute(sql);
  }
  // Add unit_cost to pre-existing extra_sale_items tables (cost at time of sale)
  try {
    await db.execute('ALTER TABLE extra_sale_items ADD COLUMN unit_cost DECIMAL(12,2) NULL AFTER unit_price');
  } catch (e) {
    // Column already exists or table missing — safe to ignore
  }
};

module.exports = { ensureExtraSchema };
