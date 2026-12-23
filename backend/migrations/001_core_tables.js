// 001 - Core schema baseline.
// Creates every core table with the CORRECT production schema
// (previously the boot block created invoices/invoice_items/credit_notes
// with a legacy wrong shape on fresh databases).
// store_id is nullable here because single_db hosts multiple stores in
// one database; per-store tenant DBs use store_template.sql instead.
// Everything is idempotent: safe to run on existing databases.

async function ensureColumn(db, table, column, type) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (!rows[0].cnt) {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    console.log(`[migrations] added column ${table}.${column}`);
  }
}

async function ensureIndex(db, table, indexName, columns) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName]
  );
  if (!rows[0].cnt) {
    await db.execute(`ALTER TABLE ${table} ADD INDEX ${indexName} (${columns})`);
    console.log(`[migrations] added index ${table}.${indexName}`);
  }
}

const TABLES = [
  // ---- Catalog ----
  `CREATE TABLE IF NOT EXISTS products (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    item_code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    hsn_code VARCHAR(20) DEFAULT '19059010',
    description TEXT,
    category VARCHAR(100) DEFAULT NULL,
    invoice_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    sale_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    grm_value DECIMAL(10,2) DEFAULT 0.00,
    gst_rate DECIMAL(5,2) DEFAULT NULL,
    image_url VARCHAR(255) DEFAULT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    shelf_life_days INT DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_products_store (store_id),
    KEY idx_products_item_code (item_code),
    KEY idx_products_active (is_active)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS decorations (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    sku VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL,
    cost DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    sale_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    stock_quantity INT NOT NULL DEFAULT 0,
    image_url VARCHAR(255) NULL,
    description TEXT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_decorations_store (store_id),
    KEY idx_decorations_sku (sku)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Inventory ----
  `CREATE TABLE IF NOT EXISTS stock_batches (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    product_id INT NOT NULL,
    quantity INT NOT NULL,
    expiry_date DATE DEFAULT NULL,
    invoice_date DATE NOT NULL,
    invoice_reference VARCHAR(255) DEFAULT NULL,
    invoice_price DECIMAL(10,2) DEFAULT NULL,
    sale_price DECIMAL(10,2) DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_batches_product (product_id),
    KEY idx_batches_store (store_id),
    KEY idx_batches_expiry (expiry_date),
    KEY idx_batches_store_expiry (store_id, expiry_date),
    CONSTRAINT fk_batches_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS stock_adjustments (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    batch_id INT NOT NULL,
    old_quantity INT NOT NULL,
    new_quantity INT NOT NULL,
    reason VARCHAR(255) DEFAULT NULL,
    staff_id INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_adjustments_batch (batch_id),
    KEY idx_adjustments_store (store_id),
    CONSTRAINT fk_adjustments_batch FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Point of sale ----
  `CREATE TABLE IF NOT EXISTS sales (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    sale_date DATETIME NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    payment_type VARCHAR(50) NOT NULL,
    staff_id INT DEFAULT 0,
    product_mrp_total DECIMAL(10,2) DEFAULT 0.00,
    decoration_mrp_total DECIMAL(10,2) DEFAULT 0.00,
    product_cost_total DECIMAL(10,2) DEFAULT 0.00,
    decoration_cost_total DECIMAL(10,2) DEFAULT 0.00,
    total_cost DECIMAL(10,2) DEFAULT 0.00,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_sales_store_date (store_id, sale_date),
    KEY idx_sales_date (sale_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS sale_items (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    sale_id INT NOT NULL,
    item_id VARCHAR(50) NOT NULL,
    batch_id INT DEFAULT NULL,
    quantity INT NOT NULL,
    unit_price DECIMAL(10,2) NOT NULL,
    total_price DECIMAL(10,2) NOT NULL,
    name VARCHAR(255) NOT NULL,
    item_type VARCHAR(50) NOT NULL DEFAULT 'product',
    gst_rate DECIMAL(5,2) DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_sale_items_sale (sale_id),
    KEY idx_sale_items_store (store_id),
    KEY idx_sale_items_batch (batch_id),
    CONSTRAINT fk_sale_items_sale FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Returns / expenses ----
  `CREATE TABLE IF NOT EXISTS returns (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    return_date DATE NOT NULL,
    type ENUM('GRM','GVN') NOT NULL,
    product_id INT NOT NULL,
    batch_id INT DEFAULT NULL,
    quantity INT NOT NULL,
    invoice_price DECIMAL(10,2) NOT NULL,
    loss_amount DECIMAL(10,2) DEFAULT 0.00,
    staff_id INT DEFAULT 0,
    rtd DECIMAL(10,2) DEFAULT 0.00,
    credit_status VARCHAR(50) DEFAULT 'pending',
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_returns_store_date (store_id, return_date),
    KEY idx_returns_product (product_id),
    KEY idx_returns_type (type),
    CONSTRAINT fk_returns_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS expenses (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    expense_date DATE NOT NULL,
    category VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    staff_id INT DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_expenses_store_date (store_id, expense_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Supplier invoices (van dispatch) — CORRECT schema ----
  `CREATE TABLE IF NOT EXISTS invoices (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    invoice_number VARCHAR(50) NOT NULL,
    invoice_date DATE DEFAULT NULL,
    store VARCHAR(255) DEFAULT NULL,
    customer_name VARCHAR(255) NOT NULL,
    customer_email VARCHAR(255) DEFAULT NULL,
    customer_phone VARCHAR(20) DEFAULT NULL,
    total_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    status ENUM('pending','cleared') NOT NULL DEFAULT 'pending',
    notes TEXT,
    created_by INT NOT NULL DEFAULT 0,
    file_reference VARCHAR(255) DEFAULT NULL,
    tax_summary JSON DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_invoices_store_date (store_id, invoice_date),
    KEY idx_invoices_number (invoice_number),
    KEY idx_invoices_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS invoice_items (
    id INT NOT NULL AUTO_INCREMENT,
    invoice_id INT NOT NULL,
    store_id INT NULL DEFAULT NULL,
    sl_no INT NOT NULL DEFAULT 1,
    item_code VARCHAR(50) DEFAULT NULL,
    item_name VARCHAR(255) NOT NULL,
    hsn_code VARCHAR(50) DEFAULT NULL,
    qty INT NOT NULL DEFAULT 1,
    uom VARCHAR(20) DEFAULT NULL,
    rate DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    total DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    taxable_value DECIMAL(10,2) DEFAULT NULL,
    gst_rate DECIMAL(5,2) DEFAULT NULL,
    gst_amount DECIMAL(10,2) DEFAULT NULL,
    -- legacy column names kept for older query paths
    product_code VARCHAR(50) DEFAULT NULL,
    quantity INT NOT NULL DEFAULT 1,
    unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    description TEXT,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_invoice_items_invoice (invoice_id),
    KEY idx_invoice_items_store (store_id),
    KEY idx_invoice_items_code (item_code),
    CONSTRAINT fk_invoice_items_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Credit notes (CRDR) — CORRECT schema ----
  `CREATE TABLE IF NOT EXISTS credit_notes (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    credit_note_number VARCHAR(50) NOT NULL,
    date DATE NOT NULL,
    return_date DATE DEFAULT NULL,
    receiver_name VARCHAR(255) NOT NULL,
    receiver_gstin VARCHAR(50) DEFAULT NULL,
    reason TEXT NOT NULL,
    total_items INT DEFAULT 0,
    gross_value DECIMAL(10,2) DEFAULT 0.00,
    net_value DECIMAL(10,2) DEFAULT 0.00,
    file_name VARCHAR(255) DEFAULT NULL,
    original_name VARCHAR(255) DEFAULT NULL,
    cloudinary_url VARCHAR(500) DEFAULT NULL,
    cloudinary_public_id VARCHAR(255) DEFAULT NULL,
    items JSON DEFAULT NULL,
    status VARCHAR(50) DEFAULT 'pending',
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_credit_notes_store_date (store_id, date),
    KEY idx_credit_notes_number (credit_note_number),
    KEY idx_credit_notes_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- ROS receipts ----
  `CREATE TABLE IF NOT EXISTS ros_receipts (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    receipt_number VARCHAR(50) NOT NULL,
    receipt_date DATE NOT NULL,
    received_from VARCHAR(255) NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    payment_method VARCHAR(100) NOT NULL,
    bills JSON DEFAULT NULL,
    file_name VARCHAR(255) DEFAULT NULL,
    original_name VARCHAR(255) DEFAULT NULL,
    cloudinary_url VARCHAR(500) DEFAULT NULL,
    cloudinary_public_id VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_ros_receipts_store_date (store_id, receipt_date),
    KEY idx_ros_receipts_number (receipt_number)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS ros_receipt_cleared_items (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    ros_receipt_id INT NOT NULL,
    item_type ENUM('invoice','credit_note') NOT NULL,
    item_id INT NOT NULL,
    bill_number VARCHAR(50) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_cleared_item (ros_receipt_id, item_type, item_id),
    KEY idx_cleared_store (store_id),
    CONSTRAINT fk_cleared_ros FOREIGN KEY (ros_receipt_id) REFERENCES ros_receipts (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // ---- Price-change audit (was never created by any migration!) ----
  `CREATE TABLE IF NOT EXISTS product_price_changes (
    id INT NOT NULL AUTO_INCREMENT,
    store_id INT NULL DEFAULT NULL,
    product_id INT NULL DEFAULT NULL,
    item_code VARCHAR(50) DEFAULT NULL,
    item_name VARCHAR(255) DEFAULT NULL,
    old_invoice_price DECIMAL(10,2) DEFAULT NULL,
    new_invoice_price DECIMAL(10,2) DEFAULT NULL,
    old_sale_price DECIMAL(10,2) DEFAULT NULL,
    new_sale_price DECIMAL(10,2) DEFAULT NULL,
    invoice_id INT NULL DEFAULT NULL,
    invoice_number VARCHAR(50) DEFAULT NULL,
    effective_date DATE DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_ppc_store (store_id),
    KEY idx_ppc_invoice (invoice_id),
    KEY idx_ppc_item (item_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

// Tomorrow AI tables (same definitions as store_template.sql, store_id nullable)
const TOMORROW_AI_TABLES = require('fs')
  .readFileSync(require('path').join(__dirname, '..', 'database', 'schema', 'store_template.sql'), 'utf8')
  .match(/CREATE TABLE IF NOT EXISTS `tomorrow_ai_[\s\S]*?utf8mb4_unicode_ci`;/g) || [];

async function up(db) {
  for (const ddl of TABLES) {
    await db.execute(ddl);
  }

  // Tomorrow AI tables: reuse the canonical DDL from store_template.sql,
  // with the {{STORE_ID}} placeholder neutralised for shared-DB use.
  for (const ddl of TOMORROW_AI_TABLES) {
    const sql = ddl
      .replace(/`/g, '')
      .replace(/INT NOT NULL DEFAULT \{\{STORE_ID\}\}/g, 'INT NULL DEFAULT NULL')
      .replace(/store_id` INT NOT NULL DEFAULT \{\{STORE_ID\}\}/g, 'store_id INT NULL DEFAULT NULL');
    await db.execute(sql);
  }

  // ---- Column convergence for existing databases (additive only) ----
  await ensureColumn(db, 'products', 'category', 'VARCHAR(100) NULL');
  await ensureColumn(db, 'products', 'shelf_life_days', 'INT NULL');
  await ensureColumn(db, 'products', 'image_url', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'products', 'store_id', 'INT NULL');
  await ensureColumn(db, 'products', 'gst_rate', 'DECIMAL(5,2) NULL');

  await ensureColumn(db, 'invoices', 'store_id', 'INT NULL');
  await ensureColumn(db, 'invoices', 'invoice_date', 'DATE NULL');
  await ensureColumn(db, 'invoices', 'file_reference', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'invoices', 'tax_summary', 'JSON NULL');

  await ensureColumn(db, 'invoice_items', 'store_id', 'INT NULL');
  await ensureColumn(db, 'invoice_items', 'item_code', 'VARCHAR(50) NULL');
  await ensureColumn(db, 'invoice_items', 'hsn_code', 'VARCHAR(50) NULL');
  await ensureColumn(db, 'invoice_items', 'qty', 'INT NOT NULL DEFAULT 1');
  await ensureColumn(db, 'invoice_items', 'uom', 'VARCHAR(20) NULL');
  await ensureColumn(db, 'invoice_items', 'rate', 'DECIMAL(10,2) NOT NULL DEFAULT 0.00');
  await ensureColumn(db, 'invoice_items', 'total', 'DECIMAL(10,2) NOT NULL DEFAULT 0.00');
  await ensureColumn(db, 'invoice_items', 'gst_rate', 'DECIMAL(5,2) NULL');
  await ensureColumn(db, 'invoice_items', 'gst_amount', 'DECIMAL(10,2) NULL');

  await ensureColumn(db, 'credit_notes', 'store_id', 'INT NULL');
  await ensureColumn(db, 'credit_notes', 'date', 'DATE NULL');
  await ensureColumn(db, 'credit_notes', 'return_date', 'DATE NULL');
  await ensureColumn(db, 'credit_notes', 'receiver_name', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'credit_notes', 'receiver_gstin', 'VARCHAR(50) NULL');
  await ensureColumn(db, 'credit_notes', 'total_items', 'INT DEFAULT 0');
  await ensureColumn(db, 'credit_notes', 'gross_value', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'credit_notes', 'net_value', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'credit_notes', 'file_name', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'credit_notes', 'original_name', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'credit_notes', 'cloudinary_url', 'VARCHAR(500) NULL');
  await ensureColumn(db, 'credit_notes', 'cloudinary_public_id', 'VARCHAR(255) NULL');
  await ensureColumn(db, 'credit_notes', 'items', 'JSON NULL');

  await ensureColumn(db, 'ros_receipts', 'store_id', 'INT NULL');
  await ensureColumn(db, 'ros_receipt_cleared_items', 'store_id', 'INT NULL');

  await ensureColumn(db, 'sales', 'store_id', 'INT NULL');
  await ensureColumn(db, 'sales', 'product_mrp_total', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'sales', 'decoration_mrp_total', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'sales', 'product_cost_total', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'sales', 'decoration_cost_total', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'sales', 'total_cost', 'DECIMAL(10,2) DEFAULT 0.00');

  await ensureColumn(db, 'sale_items', 'store_id', 'INT NULL');
  await ensureColumn(db, 'sale_items', 'batch_id', 'INT NULL');
  await ensureColumn(db, 'sale_items', 'item_type', 'VARCHAR(50) NOT NULL DEFAULT \'product\'');
  await ensureColumn(db, 'sale_items', 'gst_rate', 'DECIMAL(5,2) NULL');

  await ensureColumn(db, 'returns', 'store_id', 'INT NULL');
  await ensureColumn(db, 'returns', 'rtd', 'DECIMAL(10,2) DEFAULT 0.00');
  await ensureColumn(db, 'returns', 'credit_status', 'VARCHAR(50) DEFAULT \'pending\'');

  await ensureColumn(db, 'stock_batches', 'store_id', 'INT NULL');
  await ensureColumn(db, 'decorations', 'store_id', 'INT NULL');
  await ensureColumn(db, 'expenses', 'store_id', 'INT NULL');
  await ensureColumn(db, 'stock_adjustments', 'store_id', 'INT NULL');
  await ensureColumn(db, 'product_price_changes', 'store_id', 'INT NULL');

  // sales.sale_date must be DATETIME (was DATE on older installs)
  try {
    const [rows] = await db.execute(
      `SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales' AND COLUMN_NAME = 'sale_date'`
    );
    const type = (rows[0]?.DATA_TYPE || '').toLowerCase();
    if (type && type !== 'datetime' && type !== 'timestamp') {
      await db.execute(`ALTER TABLE sales MODIFY COLUMN sale_date DATETIME NOT NULL`);
      console.log('[migrations] modified sales.sale_date to DATETIME');
    }
  } catch (e) {
    console.warn('[migrations] sales.sale_date check warning:', e.message);
  }

  // ---- Hot-path indexes (cover existing tables too) ----
  await ensureIndex(db, 'invoices', 'idx_invoices_store_date', 'store_id, invoice_date');
  await ensureIndex(db, 'invoice_items', 'idx_invoice_items_invoice', 'invoice_id');
  await ensureIndex(db, 'invoice_items', 'idx_invoice_items_code', 'item_code');
  await ensureIndex(db, 'credit_notes', 'idx_credit_notes_store_date', 'store_id, date');
  await ensureIndex(db, 'ros_receipts', 'idx_ros_receipts_store_date', 'store_id, receipt_date');
  await ensureIndex(db, 'stock_batches', 'idx_batches_store_expiry', 'store_id, expiry_date');
  await ensureIndex(db, 'sale_items', 'idx_sale_items_batch', 'batch_id');
  await ensureIndex(db, 'sales', 'idx_sales_store_date', 'store_id, sale_date');
  await ensureIndex(db, 'returns', 'idx_returns_store_date', 'store_id, return_date');
  await ensureIndex(db, 'products', 'idx_products_item_code', 'item_code');

  console.log('[migrations] 001_core_tables complete');
}

module.exports = { name: 'core_tables', up };
