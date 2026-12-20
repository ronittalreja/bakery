-- 005_product_gst_and_sale_gst.sql — product-level GST rate + sale snapshots
-- Idempotent where possible; run once per environment.

ALTER TABLE products ADD COLUMN gst_rate DECIMAL(5,2) NULL;
ALTER TABLE sale_items ADD COLUMN gst_rate DECIMAL(5,2) NULL;

CREATE TABLE IF NOT EXISTS product_gst_history (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
