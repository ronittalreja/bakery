const logger = require('../utils/logger').createLogger('storePools');
// File: backend/config/storePools.js
//
// Bounded pool manager: one connection pool per store database.
//
// 70 stores x a naive pool of 10 = 700 connections, which no managed MySQL
// plan will accept. Instead pools are created lazily, kept small, and closed
// again once a store goes idle. Peak connections therefore track *active*
// stores, not *provisioned* stores.

const mysql = require('mysql2/promise');

const DB_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

function intEnv(name, fallback) {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function connectionLimit() {
  return intEnv('STORE_POOL_CONNECTION_LIMIT', 4);
}

function idleMs() {
  return intEnv('STORE_POOL_IDLE_MS', 5 * 60 * 1000);
}

function maxActive() {
  return intEnv('STORE_POOL_MAX_ACTIVE', 40);
}

function sslOption() {
  if (process.env.NODE_ENV === 'production') return { rejectUnauthorized: false };
  if ((process.env.DB_HOST || '').match(/aivencloud\.com|tidbcloud\.com/)) return { rejectUnauthorized: false };
  return false;
}

function baseConfig(dbName) {
  return {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'pass123',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    database: dbName,
    waitForConnections: true,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    connectTimeout: intEnv('DB_CONNECT_TIMEOUT_MS', 20000),
    ssl: sslOption(),
  };
}

/** dbName -> { pool, lastUsed, inFlight, createdAt } */
const entries = new Map();
let sweeper = null;
let closed = false;

function assertDbName(dbName) {
  if (!dbName || !DB_NAME_RE.test(dbName)) {
    const err = new Error(`Invalid store database name: ${dbName}`);
    err.statusCode = 500;
    throw err;
  }
}

function createEntry(dbName) {
  const pool = mysql.createPool({
    ...baseConfig(dbName),
    connectionLimit: connectionLimit(),
    maxIdle: connectionLimit(),
    idleTimeout: 60000,
  });
  const entry = { dbName, pool, lastUsed: Date.now(), inFlight: 0, createdAt: Date.now() };
  entries.set(dbName, entry);
  return entry;
}

function evictOne() {
  let victim = null;
  for (const entry of entries.values()) {
    if (entry.inFlight > 0) continue;
    if (!victim || entry.lastUsed < victim.lastUsed) victim = entry;
  }
  if (!victim) return false;
  entries.delete(victim.dbName);
  victim.pool.end().catch((err) => {
    logger.error(`[storePools] failed closing idle pool ${victim.dbName}:`, err.message);
  });
  return true;
}

function get(dbName) {
  if (closed) {
    const err = new Error('Store pool manager is shutting down');
    err.statusCode = 503;
    throw err;
  }
  assertDbName(dbName);

  let entry = entries.get(dbName);
  if (!entry) {
    if (entries.size >= maxActive()) {
      const evicted = evictOne();
      if (!evicted) {
        logger.warn(
          `[storePools] ${entries.size} active store pools and none idle; opening ${dbName} anyway. ` +
          `Consider raising STORE_POOL_MAX_ACTIVE or lowering STORE_POOL_CONNECTION_LIMIT.`
        );
      }
    }
    entry = createEntry(dbName);
    logger.info(`[storePools] opened pool for ${dbName} (${entries.size} active)`);
  }
  entry.lastUsed = Date.now();
  return entry;
}

async function track(entry, fn) {
  entry.inFlight += 1;
  entry.lastUsed = Date.now();
  try {
    return await fn(entry.pool);
  } finally {
    entry.inFlight -= 1;
    entry.lastUsed = Date.now();
  }
}

async function execute(dbName, sql, params) {
  const entry = get(dbName);
  return track(entry, (pool) => pool.execute(sql, params));
}

async function query(dbName, sql, params) {
  const entry = get(dbName);
  return track(entry, (pool) => pool.query(sql, params));
}

async function getConnection(dbName) {
  const entry = get(dbName);
  entry.inFlight += 1;
  entry.lastUsed = Date.now();

  let connection;
  try {
    connection = await entry.pool.getConnection();
  } catch (err) {
    entry.inFlight -= 1;
    throw err;
  }

  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    entry.inFlight -= 1;
    entry.lastUsed = Date.now();
  };

  const originalRelease = connection.release.bind(connection);
  const originalDestroy = connection.destroy.bind(connection);
  connection.release = () => {
    releaseOnce();
    return originalRelease();
  };
  connection.destroy = () => {
    releaseOnce();
    return originalDestroy();
  };

  return connection;
}

function startIdleSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const cutoff = Date.now() - idleMs();
    for (const entry of [...entries.values()]) {
      if (entry.inFlight === 0 && entry.lastUsed < cutoff) {
        entries.delete(entry.dbName);
        entry.pool.end().catch(() => {});
        logger.info(`[storePools] closed idle pool for ${entry.dbName}`);
      }
    }
  }, Math.max(15000, Math.min(60000, Math.floor(idleMs() / 2))));
  if (typeof sweeper.unref === 'function') sweeper.unref();
}

async function close(dbName) {
  const entry = entries.get(dbName);
  if (!entry) return;
  entries.delete(dbName);
  await entry.pool.end().catch(() => {});
}

async function closeAll() {
  closed = true;
  if (sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
  const all = [...entries.values()];
  entries.clear();
  await Promise.all(all.map((entry) => entry.pool.end().catch(() => {})));
}

function stats() {
  return {
    activePools: entries.size,
    maxActive: maxActive(),
    connectionLimit: connectionLimit(),
    idleMs: idleMs(),
    stores: [...entries.values()].map((entry) => ({
      dbName: entry.dbName,
      inFlight: entry.inFlight,
      idleForMs: Date.now() - entry.lastUsed,
    })),
  };
}

startIdleSweeper();

module.exports = {
  get,
  execute,
  query,
  getConnection,
  track,
  close,
  closeAll,
  stats,
  assertDbName,
};
