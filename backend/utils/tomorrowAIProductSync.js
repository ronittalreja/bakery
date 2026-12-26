const db = require('../config/database');
const logger = require('./logger').createLogger('tomorrowAIProductSync');

// Keeps tomorrow_ai_product_master in sync with the real products table.
// New products land with ml_group_id '0' = pending/unmapped; the ML Groups
// page is where they get serialized into real groups (001, 002, ...).

function classifyItemType(name, category) {
  const nameLower = String(name || '').toLowerCase();
  const categoryLower = String(category || '').toLowerCase();
  if (nameLower.includes('box') || nameLower.includes('packing') || nameLower.includes('wrap') ||
      nameLower.includes('tray') || nameLower.includes('ribbon') || nameLower.includes('board') ||
      categoryLower.includes('packing')) return 'PACKING_MATERIAL';
  if (nameLower.includes('custom') || nameLower.includes('special') || nameLower.includes('order') ||
      nameLower.includes('personalized') || nameLower.includes('photo') || nameLower.includes('message')) {
    return 'SPECIAL_ORDER';
  }
  return 'DISPLAY';
}

// Upsert a products-table row into tomorrow_ai_product_master.
// Never throws — forecasting sync must not break product/invoice writes.
async function ensureProductInMaster({ productId, name, category, price }) {
  try {
    if (!productId || !name) return;
    const pid = String(productId);
    const [existing] = await db.execute(
      'SELECT product_id FROM tomorrow_ai_product_master WHERE product_id = ? OR name = ?',
      [pid, name]
    );
    if (existing.length) return;
    await db.execute(
      `INSERT INTO tomorrow_ai_product_master
       (product_id, name, category, price, item_type, ml_group_id, mapping_status, active)
       VALUES (?, ?, ?, ?, ?, '0', 'pending', TRUE)`,
      [pid, name, category || null, price ?? null, classifyItemType(name, category)]
    );
  } catch (e) {
    logger.warn(`[product-master] ensure failed for ${name}: ${e.message}`);
  }
}

// Next serialized group id: '001', '002', ... (3 digits, grows past 999)
async function nextMLGroupId() {
  const [rows] = await db.execute(
    `SELECT ml_group_id FROM tomorrow_ai_product_master
     WHERE ml_group_id REGEXP '^[0-9]+$'`
  );
  let max = 0;
  for (const r of rows) {
    const n = parseInt(r.ml_group_id, 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1).padStart(3, '0');
}

module.exports = { ensureProductInMaster, nextMLGroupId, classifyItemType };
