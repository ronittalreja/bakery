// 004 - Extra Products schema (extra_products, extra_product_stock,
// extra_sales, extra_sale_items). Delegates to the existing idempotent
// ensure module.
async function up(db) {
  await require('../utils/ensureExtraSchema').ensureExtraSchema();
  console.log('[migrations] 004_extra_schema complete');
}

module.exports = { name: 'extra_schema', up };
