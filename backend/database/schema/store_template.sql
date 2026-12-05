-- ============================================================================
-- Bakery per-store database template
-- ----------------------------------------------------------------------------
-- Applied once per tenant database by backend/services/provisioning.js.
-- Every table is scoped to exactly one store, so `store_id` is a fixed
-- constant ({{STORE_ID}}) rather than a filter that callers may forget.
--
-- Placeholders:
--   {{STORE_ID}}  numeric id of the store in the registry `stores` table
--
-- Notes:
--   * `stores` and `users` live in the control-plane (registry) database only.
--   * Unique keys that used to be global (item_code, invoice_number,
--     receipt_number, ...) are now naturally per-store because each store has
--     its own database.
--   * `store_id` is NOT NULL with a default so that legacy INSERT statements
--     that omit it still write the correct tenant.
-- ============================================================================

SET FOREIGN_KEY_CHECKS = 0;

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `products` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `item_code` VARCHAR(50) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `hsn_code` VARCHAR(20) DEFAULT '19059010',
  `description` TEXT,
  `category` VARCHAR(100) DEFAULT NULL,
  `invoice_price` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `sale_price` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `grm_value` DECIMAL(10,2) DEFAULT 0.00,
  `image_url` VARCHAR(255) DEFAULT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `shelf_life_days` INT DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_products_item_code` (`item_code`),
  KEY `idx_products_store` (`store_id`),
  KEY `idx_products_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `decorations` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sku` VARCHAR(50) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `category` VARCHAR(100) NOT NULL,
  `cost` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `sale_price` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `stock_quantity` INT NOT NULL DEFAULT 0,
  `image_url` VARCHAR(255) DEFAULT NULL,
  `description` TEXT,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_decorations_sku` (`sku`),
  KEY `idx_decorations_store` (`store_id`),
  KEY `idx_decorations_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Inventory
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `stock_batches` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `product_id` INT NOT NULL,
  `quantity` INT NOT NULL,
  `expiry_date` DATE DEFAULT NULL,
  `invoice_date` DATE NOT NULL,
  `invoice_reference` VARCHAR(255) DEFAULT NULL,
  `invoice_price` DECIMAL(10,2) DEFAULT NULL,
  `sale_price` DECIMAL(10,2) DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_batches_product` (`product_id`),
  KEY `idx_batches_store` (`store_id`),
  KEY `idx_batches_expiry` (`expiry_date`),
  KEY `idx_batches_store_expiry` (`store_id`, `expiry_date`),
  CONSTRAINT `fk_batches_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `stock_adjustments` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `batch_id` INT NOT NULL,
  `old_quantity` INT NOT NULL,
  `new_quantity` INT NOT NULL,
  `reason` VARCHAR(255) DEFAULT NULL,
  `staff_id` INT NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_adjustments_batch` (`batch_id`),
  KEY `idx_adjustments_store` (`store_id`),
  CONSTRAINT `fk_adjustments_batch` FOREIGN KEY (`batch_id`) REFERENCES `stock_batches` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Point of sale
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `sales` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sale_date` DATETIME NOT NULL,
  `total_amount` DECIMAL(10,2) NOT NULL,
  `payment_type` VARCHAR(50) NOT NULL,
  `staff_id` INT DEFAULT 0,
  `product_mrp_total` DECIMAL(10,2) DEFAULT 0.00,
  `decoration_mrp_total` DECIMAL(10,2) DEFAULT 0.00,
  `product_cost_total` DECIMAL(10,2) DEFAULT 0.00,
  `decoration_cost_total` DECIMAL(10,2) DEFAULT 0.00,
  `total_cost` DECIMAL(10,2) DEFAULT 0.00,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sales_store_date` (`store_id`, `sale_date`),
  KEY `idx_sales_date` (`sale_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `sale_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sale_id` INT NOT NULL,
  `item_id` VARCHAR(50) NOT NULL,
  `batch_id` INT DEFAULT NULL,
  `quantity` INT NOT NULL,
  `unit_price` DECIMAL(10,2) NOT NULL,
  `total_price` DECIMAL(10,2) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `item_type` VARCHAR(50) NOT NULL DEFAULT 'product',
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sale_items_sale` (`sale_id`),
  KEY `idx_sale_items_store` (`store_id`),
  CONSTRAINT `fk_sale_items_sale` FOREIGN KEY (`sale_id`) REFERENCES `sales` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Returns / damages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `returns` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `return_date` DATE NOT NULL,
  `type` ENUM('GRM','GVN') NOT NULL,
  `product_id` INT NOT NULL,
  `batch_id` INT DEFAULT NULL,
  `quantity` INT NOT NULL,
  `invoice_price` DECIMAL(10,2) NOT NULL,
  `loss_amount` DECIMAL(10,2) DEFAULT 0.00,
  `staff_id` INT DEFAULT 0,
  `rtd` DECIMAL(10,2) DEFAULT 0.00,
  `credit_status` VARCHAR(50) DEFAULT 'pending',
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_returns_store_date` (`store_id`, `return_date`),
  KEY `idx_returns_product` (`product_id`),
  KEY `idx_returns_type` (`type`),
  CONSTRAINT `fk_returns_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `expenses` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `expense_date` DATE NOT NULL,
  `category` VARCHAR(100) NOT NULL,
  `description` TEXT NOT NULL,
  `amount` DECIMAL(10,2) NOT NULL,
  `staff_id` INT DEFAULT 0,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_expenses_store_date` (`store_id`, `expense_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Supplier invoices (van dispatch)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `invoices` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `invoice_number` VARCHAR(50) NOT NULL,
  `invoice_date` DATE DEFAULT NULL,
  `store` VARCHAR(255) DEFAULT NULL,
  `customer_name` VARCHAR(255) NOT NULL,
  `customer_email` VARCHAR(255) DEFAULT NULL,
  `customer_phone` VARCHAR(20) DEFAULT NULL,
  `total_amount` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `tax_amount` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `discount_amount` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `status` ENUM('pending','cleared') NOT NULL DEFAULT 'pending',
  `notes` TEXT,
  `created_by` INT NOT NULL DEFAULT 0,
  `file_reference` VARCHAR(255) DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_invoices_number` (`invoice_number`),
  KEY `idx_invoices_store_date` (`store_id`, `invoice_date`),
  KEY `idx_invoices_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `invoice_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `invoice_id` INT NOT NULL,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sl_no` INT NOT NULL DEFAULT 1,
  `item_code` VARCHAR(50) DEFAULT NULL,
  `item_name` VARCHAR(255) NOT NULL,
  `hsn_code` VARCHAR(50) DEFAULT NULL,
  `qty` INT NOT NULL DEFAULT 1,
  `uom` VARCHAR(20) DEFAULT NULL,
  `rate` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `total` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  -- legacy column names kept for older query paths
  `product_code` VARCHAR(50) DEFAULT NULL,
  `quantity` INT NOT NULL DEFAULT 1,
  `unit_price` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `description` TEXT,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_invoice_items_invoice` (`invoice_id`),
  KEY `idx_invoice_items_store` (`store_id`),
  KEY `idx_invoice_items_code` (`item_code`),
  CONSTRAINT `fk_invoice_items_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Credit notes (CRDR)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `credit_notes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `credit_note_number` VARCHAR(50) NOT NULL,
  `date` DATE NOT NULL,
  `return_date` DATE DEFAULT NULL,
  `receiver_name` VARCHAR(255) NOT NULL,
  `receiver_gstin` VARCHAR(50) DEFAULT NULL,
  `reason` TEXT NOT NULL,
  `total_items` INT DEFAULT 0,
  `gross_value` DECIMAL(10,2) DEFAULT 0.00,
  `net_value` DECIMAL(10,2) DEFAULT 0.00,
  `file_name` VARCHAR(255) DEFAULT NULL,
  `original_name` VARCHAR(255) DEFAULT NULL,
  `cloudinary_url` VARCHAR(500) DEFAULT NULL,
  `cloudinary_public_id` VARCHAR(255) DEFAULT NULL,
  `items` JSON DEFAULT NULL,
  `status` VARCHAR(50) DEFAULT 'pending',
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_credit_notes_number_date` (`credit_note_number`, `date`),
  KEY `idx_credit_notes_store_date` (`store_id`, `date`),
  KEY `idx_credit_notes_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- ROS receipts (bank/collection reconciliation)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `ros_receipts` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `receipt_number` VARCHAR(50) NOT NULL,
  `receipt_date` DATE NOT NULL,
  `received_from` VARCHAR(255) NOT NULL,
  `total_amount` DECIMAL(10,2) NOT NULL,
  `payment_method` VARCHAR(100) NOT NULL,
  `bills` JSON DEFAULT NULL,
  `file_name` VARCHAR(255) DEFAULT NULL,
  `original_name` VARCHAR(255) DEFAULT NULL,
  `cloudinary_url` VARCHAR(500) DEFAULT NULL,
  `cloudinary_public_id` VARCHAR(255) DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ros_receipts_number` (`receipt_number`),
  KEY `idx_ros_receipts_store_date` (`store_id`, `receipt_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ros_receipt_cleared_items` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `ros_receipt_id` INT NOT NULL,
  `item_type` ENUM('invoice','credit_note') NOT NULL,
  `item_id` INT NOT NULL,
  `bill_number` VARCHAR(50) NOT NULL,
  `amount` DECIMAL(10,2) NOT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cleared_item` (`ros_receipt_id`, `item_type`, `item_id`),
  KEY `idx_cleared_store` (`store_id`),
  CONSTRAINT `fk_cleared_ros` FOREIGN KEY (`ros_receipt_id`) REFERENCES `ros_receipts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Tomorrow AI (demand forecasting)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `tomorrow_ai_product_master` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `product_id` VARCHAR(50) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `category` VARCHAR(100) DEFAULT NULL,
  `size` VARCHAR(50) DEFAULT NULL,
  `variant` VARCHAR(100) DEFAULT NULL,
  `price` DECIMAL(10,2) DEFAULT NULL,
  `item_type` ENUM('DISPLAY','SPECIAL_ORDER','PACKING_MATERIAL','OTHER') DEFAULT 'OTHER',
  `ml_group_id` VARCHAR(50) NOT NULL,
  `active` TINYINT(1) DEFAULT 1,
  `mapping_status` ENUM('pending','approved','notforuse') DEFAULT 'pending',
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ai_product` (`product_id`),
  KEY `idx_ai_ml_group` (`ml_group_id`),
  KEY `idx_ai_item_type` (`item_type`),
  KEY `idx_ai_active` (`active`),
  KEY `idx_ai_store` (`store_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_product_aliases` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `product_id` VARCHAR(50) NOT NULL,
  `historical_item_code` VARCHAR(50) NOT NULL,
  `historical_name` VARCHAR(255) DEFAULT NULL,
  `effective_from` DATE DEFAULT NULL,
  `effective_to` DATE DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_alias_historical_code` (`historical_item_code`),
  KEY `idx_alias_product` (`product_id`),
  KEY `idx_alias_store` (`store_id`),
  CONSTRAINT `fk_alias_product` FOREIGN KEY (`product_id`) REFERENCES `tomorrow_ai_product_master` (`product_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_events` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `event_name` VARCHAR(100) NOT NULL,
  `event_type` ENUM('FESTIVAL','HOLIDAY','SPECIAL_DAY','OTHER','fixed','dynamic') DEFAULT 'OTHER',
  `event_date` DATE DEFAULT NULL,
  `year` INT NOT NULL,
  `description` TEXT,
  `is_fixed_date` TINYINT(1) DEFAULT 0,
  `status` ENUM('pending','approved','rejected') DEFAULT 'pending',
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_event_date` (`event_name`, `event_date`, `year`, `store_id`),
  KEY `idx_events_date` (`event_date`),
  KEY `idx_events_year` (`year`),
  KEY `idx_events_store` (`store_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_daily_sales` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sale_date` DATE DEFAULT NULL,
  `ml_group_id` VARCHAR(50) NOT NULL,
  `actual_sales` INT DEFAULT 0,
  `is_shop_open` TINYINT(1) DEFAULT 1,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_daily_sales` (`sale_date`, `ml_group_id`, `store_id`),
  KEY `idx_daily_sales_date` (`sale_date`),
  KEY `idx_daily_sales_group` (`ml_group_id`),
  KEY `idx_daily_sales_store_date` (`store_id`, `sale_date`),
  CONSTRAINT `fk_daily_sales_group` FOREIGN KEY (`ml_group_id`) REFERENCES `tomorrow_ai_product_master` (`ml_group_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_predictions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `prediction_date` DATE NOT NULL,
  `product_id` VARCHAR(50) NOT NULL,
  `ml_group_id` VARCHAR(50) NOT NULL,
  `predicted_demand` INT NOT NULL,
  `recommended_order` INT NOT NULL,
  `model_version` VARCHAR(50) DEFAULT 'v1.0',
  `prediction_generated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `actual_sales` INT DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_predictions` (`prediction_date`, `product_id`, `store_id`),
  KEY `idx_predictions_product` (`product_id`),
  KEY `idx_predictions_date` (`prediction_date`),
  KEY `idx_predictions_group` (`ml_group_id`),
  KEY `idx_predictions_store` (`store_id`),
  CONSTRAINT `fk_predictions_product` FOREIGN KEY (`product_id`) REFERENCES `tomorrow_ai_product_master` (`product_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_features` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `date` DATE NOT NULL,
  `ml_group_id` VARCHAR(50) NOT NULL,
  `target` INT DEFAULT NULL,
  `lag_1` INT DEFAULT NULL,
  `lag_7` INT DEFAULT NULL,
  `lag_14` INT DEFAULT NULL,
  `lag_28` INT DEFAULT NULL,
  `rolling_avg_7` DECIMAL(10,2) DEFAULT NULL,
  `rolling_avg_14` DECIMAL(10,2) DEFAULT NULL,
  `rolling_avg_28` DECIMAL(10,2) DEFAULT NULL,
  `day_of_week` TINYINT DEFAULT NULL,
  `is_weekend` TINYINT(1) DEFAULT NULL,
  `day_of_month` TINYINT DEFAULT NULL,
  `month` TINYINT DEFAULT NULL,
  `week_of_year` TINYINT DEFAULT NULL,
  `sales_same_date_prev_year` INT DEFAULT NULL,
  `sales_same_date_2_years_ago` INT DEFAULT NULL,
  `event_name` VARCHAR(100) DEFAULT NULL,
  `is_event_day` TINYINT(1) DEFAULT NULL,
  `days_to_event` INT DEFAULT NULL,
  `days_after_event` INT DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_features` (`date`, `ml_group_id`, `store_id`),
  KEY `idx_features_store_date` (`store_id`, `date`),
  KEY `idx_features_group` (`ml_group_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tomorrow_ai_sync_log` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT NOT NULL DEFAULT {{STORE_ID}},
  `sync_date` DATE NOT NULL,
  `sync_type` ENUM('FULL','INCREMENTAL') DEFAULT 'INCREMENTAL',
  `records_processed` INT DEFAULT 0,
  `status` ENUM('SUCCESS','FAILED','PARTIAL') DEFAULT 'SUCCESS',
  `error_message` TEXT,
  `started_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `completed_at` TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sync_log_store_date` (`store_id`, `sync_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Per-store schema bookkeeping
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `store_meta` (
  `meta_key` VARCHAR(100) NOT NULL,
  `meta_value` VARCHAR(500) DEFAULT NULL,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`meta_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `store_meta` (`meta_key`, `meta_value`)
VALUES ('schema_version', '1'), ('store_id', '{{STORE_ID}}')
ON DUPLICATE KEY UPDATE `meta_value` = VALUES(`meta_value`);

SET FOREIGN_KEY_CHECKS = 1;
