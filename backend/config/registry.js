// File: backend/config/registry.js
//
// Control-plane access: store registry + identity.
//
// In `multi_db` mode every lookup goes to the registry database. In the
// default `single_db` mode the same helpers transparently use the legacy
// database, so the application keeps working before the migration is applied.

const mysql = require('mysql2/promise');
const storePools = require('./storePools');

const STORE_CACHE_MS = (() => {
  const value = parseInt(process.env.STORE_META_CACHE_MS, 10);
  return Number.isFinite(value) && value >= 0 ? value : 60000;
})();

function isMultiMode() {
  return (process.env.TENANCY_MODE || 'single_db').toLowerCase() === 'multi_db';
}

function registryDbName() {
  return process.env.DB_REGISTRY_NAME || 'bakery_registry';
}

function legacyDbName() {
  return process.env.DB_NAME || 'monginis_db';
}

function sslOption() {
  if (process.env.NODE_ENV === 'production') return { rejectUnauthorized: false };
  if ((process.env.DB_HOST || '').match(/aivencloud\.com|tidbcloud\.com/)) return { rejectUnauthorized: false };
  return false;
}

let registryPool = null;

function getRegistryPool() {
  if (!isMultiMode()) return null;
  if (!registryPool) {
    registryPool = mysql.createPool({
      host: process.env.DB_HOST || 'localhost',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || 'pass123',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      database: registryDbName(),
      waitForConnections: true,
      queueLimit: 0,
      connectionLimit: parseInt(process.env.REGISTRY_POOL_CONNECTION_LIMIT || '10', 10),
      enableKeepAlive: true,
      connectTimeout: 20000,
      ssl: sslOption(),
    });
  }
  return registryPool;
}

async function execute(sql, params) {
  if (isMultiMode()) return getRegistryPool().execute(sql, params);
  return storePools.execute(legacyDbName(), sql, params);
}

async function query(sql, params) {
  if (isMultiMode()) return getRegistryPool().query(sql, params);
  return storePools.query(legacyDbName(), sql, params);
}

async function getConnection() {
  if (isMultiMode()) return getRegistryPool().getConnection();
  return storePools.getConnection(legacyDbName());
}

// --------------------------------------------------------------------------
// Store metadata cache
// --------------------------------------------------------------------------
const storeById = new Map();
const storeByCode = new Map();

function cacheStore(store) {
  if (!store) return store;
  storeById.set(Number(store.id), { store, at: Date.now() });
  if (store.store_code) {
    storeByCode.set(String(store.store_code).toUpperCase(), { store, at: Date.now() });
  }
  return store;
}

function invalidateStore(storeOrId) {
  if (storeOrId && typeof storeOrId === 'object') {
    storeById.delete(Number(storeOrId.id));
    if (storeOrId.store_code) storeByCode.delete(String(storeOrId.store_code).toUpperCase());
    for (const [code, value] of storeByCode.entries()) {
      if (Number(value.store.id) === Number(storeOrId.id)) storeByCode.delete(code);
    }
    return;
  }
  const entry = storeById.get(Number(storeOrId));
  storeById.delete(Number(storeOrId));
  if (entry && entry.store.store_code) storeByCode.delete(String(entry.store.store_code).toUpperCase());
}

function invalidateAll() {
  storeById.clear();
  storeByCode.clear();
}

async function getStoreById(id, options = {}) {
  const numeric = Number(id);
  if (!Number.isFinite(numeric)) return null;
  const cached = storeById.get(numeric);
  if (!options.fresh && cached && Date.now() - cached.at < STORE_CACHE_MS) return cached.store;
  try {
    const [rows] = await execute('SELECT * FROM stores WHERE id = ? LIMIT 1', [numeric]);
    if (!rows.length) {
      storeById.delete(numeric);
      return null;
    }
    return cacheStore(rows[0]);
  } catch (err) {
    if (cached) return cached.store;
    throw err;
  }
}

async function getStoreByCode(code, options = {}) {
  if (!code) return null;
  const key = String(code).toUpperCase();
  const cached = storeByCode.get(key);
  if (!options.fresh && cached && Date.now() - cached.at < STORE_CACHE_MS) return cached.store;
  const [rows] = await execute('SELECT * FROM stores WHERE UPPER(store_code) = ? LIMIT 1', [key]);
  if (!rows.length) {
    storeByCode.delete(key);
    return null;
  }
  return cacheStore(rows[0]);
}

async function listStores(where = '', params = []) {
  const [rows] = await execute(`SELECT * FROM stores ${where} ORDER BY store_code ASC`, params);
  rows.forEach(cacheStore);
  return rows;
}

async function listActiveStores() {
  return listStores("WHERE status = 'active' AND db_status = 'ready'");
}

// --------------------------------------------------------------------------
// Identity
// --------------------------------------------------------------------------
async function findUserByUsername(username) {
  const [rows] = await execute('SELECT * FROM users WHERE username = ? LIMIT 1', [username]);
  return rows[0] || null;
}

async function findUserById(id) {
  const [rows] = await execute('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}

async function listUsersForStore(storeId) {
  const [rows] = await execute(
    'SELECT id, username, role, store_id, is_active, created_at FROM users WHERE store_id = ? ORDER BY id ASC',
    [storeId]
  );
  return rows;
}

// --------------------------------------------------------------------------
// Audit
// --------------------------------------------------------------------------
async function recordAudit({ actorId = null, actorUsername = null, action, entity = null, entityId = null, storeId = null, detail = null }) {
  try {
    await execute(
      `INSERT INTO audit_log (actor_id, actor_username, action, entity, entity_id, store_id, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [actorId, actorUsername, action, entity, entityId == null ? null : String(entityId), storeId, detail ? JSON.stringify(detail) : null]
    );
  } catch (err) {
    console.warn('[registry] audit write failed:', err.message);
  }
}

async function healthCheck() {
  if (!isMultiMode()) {
    await execute('SELECT 1 AS ok');
    return { mode: 'single_db', ok: true, database: legacyDbName() };
  }
  const [rows] = await execute('SELECT COUNT(*) AS stores FROM stores');
  return {
    mode: 'multi_db',
    ok: true,
    database: registryDbName(),
    stores: rows[0].stores,
  };
}

async function close() {
  if (registryPool) {
    await registryPool.end().catch(() => {});
    registryPool = null;
  }
}

module.exports = {
  isMultiMode,
  registryDbName,
  legacyDbName,
  execute,
  query,
  getConnection,
  getStoreById,
  getStoreByCode,
  listStores,
  listActiveStores,
  invalidateStore,
  invalidateAll,
  findUserByUsername,
  findUserById,
  listUsersForStore,
  recordAudit,
  healthCheck,
  close,
};
