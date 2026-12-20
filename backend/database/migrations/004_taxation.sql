-- 004_taxation.sql — GST fields on invoice items + tax summary on invoices
-- Idempotent: safe to run multiple times.

ALTER TABLE invoice_items
  ADD COLUMN taxable_value DECIMAL(12,2) NULL,
  ADD COLUMN gst_rate DECIMAL(5,2) NULL,
  ADD COLUMN gst_amount DECIMAL(12,2) NULL,
  ADD COLUMN discount DECIMAL(12,2) NULL;

ALTER TABLE invoices
  ADD COLUMN tax_summary JSON NULL;
