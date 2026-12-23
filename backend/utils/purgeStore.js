// Fully delete a store and ALL of its data — used when a store created via
// Store Setup (or explicitly deleted in Manage Stores) must free its Store ID.
// Deletes every table that has a store_id column, plus child rows in tables
// that only link through a parent (sale_items, stock_adjustments,
// tomorrow_ai_product_aliases, device_tokens).
const purgeStoreData = async (connection, storeId, storeCode = null, keep = new Set()) => {
  // Setup tasks link via setup_id, not store_id — clean them before setups go
  await connection.execute(
    `DELETE t FROM store_setup_tasks t JOIN store_setups s ON t.setup_id = s.id WHERE s.store_id = ?`,
    [storeId]
  ).catch(() => {});

  // Child tables without store_id — delete via parent join first
  await connection.execute(
    `DELETE si FROM sale_items si JOIN sales s ON si.sale_id = s.id WHERE s.store_id = ?`,
    [storeId]
  );
  await connection.execute(
    `DELETE sa FROM stock_adjustments sa JOIN stock_batches sb ON sa.batch_id = sb.id WHERE sb.store_id = ?`,
    [storeId]
  );
  await connection.execute(
    `DELETE a FROM tomorrow_ai_product_aliases a
     JOIN tomorrow_ai_product_master m ON a.product_id = m.id WHERE m.store_id = ?`,
    [storeId]
  );
  if (storeCode) {
    await connection.execute(`DELETE FROM device_tokens WHERE username = ?`, [storeCode]);
  }

  // Every table with a store_id column (includes users, invoices, sales, etc.)
  const [tables] = await connection.execute(
    `SELECT TABLE_NAME AS t FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'store_id'`
  );
  for (const { t } of tables) {
    if (keep.has(t)) continue;
    await connection.execute(`DELETE FROM \`${t}\` WHERE store_id = ?`, [storeId]);
  }
};

module.exports = { purgeStoreData };
