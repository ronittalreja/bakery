// 003 - Tax schema (products.gst_rate, sale_items.gst_rate,
// product_gst_history, invoice_items tax cols, invoices.tax_summary).
// Delegates to the existing idempotent ensure module.
async function up(db) {
  await require('../utils/ensureTaxSchema').ensureTaxSchema();
  console.log('[migrations] 003_tax_schema complete');
}

module.exports = { name: 'tax_schema', up };
