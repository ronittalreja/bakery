// File: backend/utils/storeStatus.js
// Cached store on/off lookup. The stores.status column ('active'/'inactive')
// is the switch: inactive stores can't log in and their sessions are
// rejected by authMiddleware. Cached briefly so per-request auth checks
// don't hit the DB; invalidateStore() is called on every status change.
const db = require('../config/database');

const TTL_MS = 30 * 1000;
const cache = new Map(); // storeId -> { status, expires }

async function getStoreStatus(storeId) {
  const id = Number(storeId);
  if (!id) return 'active';
  const hit = cache.get(id);
  if (hit && hit.expires > Date.now()) return hit.status;
  const [rows] = await db.execute('SELECT status FROM stores WHERE id = ?', [id]);
  const status = rows[0]?.status || 'active';
  cache.set(id, { status, expires: Date.now() + TTL_MS });
  return status;
}

async function isStoreActive(storeId) {
  return (await getStoreStatus(storeId)) === 'active';
}

function invalidateStore(storeId) {
  cache.delete(Number(storeId));
}

module.exports = { getStoreStatus, isStoreActive, invalidateStore };
