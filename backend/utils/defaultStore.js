// Resolves the "default" store (R3309) without hardcoding its numeric id.
// DEFAULT_STORE_ID env wins; otherwise looked up by store_code and cached.
const db = require('../config/database');

const DEFAULT_STORE_CODE = 'R3309';
let cached = null;

const getDefaultStoreId = async () => {
  if (cached) return cached;
  if (process.env.DEFAULT_STORE_ID) {
    cached = parseInt(process.env.DEFAULT_STORE_ID, 10);
    return cached;
  }
  try {
    const [rows] = await db.execute(
      'SELECT id FROM stores WHERE store_code = ? LIMIT 1',
      [DEFAULT_STORE_CODE]
    );
    cached = rows[0]?.id ?? null;
  } catch (e) {
    console.error('[defaultStore] lookup failed:', e.message);
    cached = null;
  }
  return cached;
};

module.exports = { getDefaultStoreId, DEFAULT_STORE_CODE };
