// File: backend/models/InvoiceItem.js
const db = require('../config/database');

let taxColumnsEnsured = false;
const ensureTaxColumns = async (connection = db) => {
  if (taxColumnsEnsured) return;
  for (const col of [
    'taxable_value DECIMAL(12,2) DEFAULT NULL',
    'gst_rate DECIMAL(5,2) DEFAULT NULL',
    'gst_amount DECIMAL(12,2) DEFAULT NULL',
  ]) {
    const name = col.split(' ')[0];
    try {
      await connection.execute(`ALTER TABLE invoice_items ADD COLUMN ${col}`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }
  taxColumnsEnsured = true;
};

class InvoiceItem {
  static async create(itemData, connection = db) {
    try {
      await ensureTaxColumns(connection);
      await connection.execute(
        'INSERT INTO invoice_items (invoice_id, store_id, sl_no, item_code, item_name, hsn_code, qty, uom, rate, total, taxable_value, gst_rate, gst_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          itemData.invoiceId,
          itemData.store_id || null,
          itemData.slNo,
          itemData.itemCode,
          itemData.itemName,
          itemData.hsnCode,
          itemData.qty,
          itemData.uom,
          itemData.rate,
          itemData.total,
          itemData.taxableValue ?? null,
          itemData.gstRate ?? null,
          itemData.gstAmount ?? null
        ]
      );
    } catch (error) {
      console.error('Error in InvoiceItem.create:', error);
      throw error;
    }
  }

  static async bulkCreate(items, connection = db) {
    if (!items || items.length === 0) return;
    await ensureTaxColumns(connection);
    const placeholders = items.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const params = items.flatMap((it) => [
      it.invoiceId, it.store_id || null, it.slNo, it.itemCode, it.itemName, it.hsnCode,
      it.qty, it.uom, it.rate, it.total,
      it.taxableValue ?? null, it.gstRate ?? null, it.gstAmount ?? null,
    ]);
    await connection.execute(
      `INSERT INTO invoice_items (invoice_id, store_id, sl_no, item_code, item_name, hsn_code, qty, uom, rate, total, taxable_value, gst_rate, gst_amount) VALUES ${placeholders}`,
      params
    );
  }
}

module.exports = InvoiceItem;
