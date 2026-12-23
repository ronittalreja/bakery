const logger = require('../utils/logger').createLogger('provisioning');
// File: backend/services/provisioning.js
//
// Creates and governs tenant databases.
//
// A store is "provisioned" when:
//   1. a registry row exists,
//   2. its own database exists with the full schema,
//   3. (optionally) the catalog has been cloned from a reference store,
//   4. a store-manager credential exists.
//
// All steps are idempotent so the onboarding command can be re-run safely.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const registry = require('../config/registry');
const storePools = require('../config/storePools');

const TEMPLATE_PATH = path.join(__dirname, '..', 'database', 'schema', 'store_template.sql');
const STORE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;

class ProvisioningError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ProvisioningError';
    this.statusCode = statusCode;
  }
}

function normalizeStoreCode(code) {
  return String(code || '').trim().toUpperCase();
}

function dbPrefix() {
  return process.env.DB_PREFIX || 'bakery_store_';
}

function storeDbNameFor(storeCode) {
  const normalized = normalizeStoreCode(storeCode);
  if (!STORE_CODE_RE.test(normalized)) {
    throw new ProvisioningError(`Invalid store code "${storeCode}". Use 2-32 letters, digits, "-" or "_".`);
  }
  const dbName = `${dbPrefix()}${normalized.toLowerCase().replace(/-/g, '_')}`;
  storePools.assertDbName(dbName);
  return dbName;
}

function adminConnectionConfig(database) {
  const ssl = process.env.NODE_ENV === 'production' || (process.env.DB_HOST || '').includes('aivencloud.com')
    ? { rejectUnauthorized: false }
    : false;
  return {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'pass123',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    database,
    multipleStatements: true,
    ssl,
    connectTimeout: 20000,
  };
}

async function openAdminConnection(database) {
  return mysql.createConnection(adminConnectionConfig(database));
}

function generatePassword(length = 16) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;
  const pick = (set) => set[crypto.randomInt(0, set.length)];

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) chars.push(pick(all));

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function ensureDatabase(conn, dbName) {
  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
}

async function applySchemaTemplate(conn, dbName, storeId) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const sql = template.replace(/\{\{STORE_ID\}\}/g, String(storeId));
  await conn.query(sql);
}

async function tableColumns(conn, dbName, table) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME AS name
       FROM information_schema.columns
      WHERE table_schema = ? AND table_name = ?`,
    [dbName, table]
  );
  return new Set(rows.map((row) => row.name));
}

/**
 * Copy selected rows from a reference store database into the new one.
 * `id`, `created_at` and `updated_at` are intentionally not copied so the new
 * database gets its own identity space.
 */
async function cloneTable(conn, { sourceDb, targetDb, table, storeId, columns, where = '' }) {
  const available = await tableColumns(conn, sourceDb, table);
  if (!available.size) return { table, copied: 0, skipped: 'source table missing' };

  const usable = columns.filter((column) => available.has(column));
  if (!usable.length) return { table, copied: 0, skipped: 'no matching columns' };

  const columnList = usable.map((column) => `\`${column}\``).join(', ');
  const selectList = usable
    .map((column) => (column === 'store_id' ? String(storeId) : `\`${column}\``))
    .join(', ');

  const [result] = await conn.query(
    `INSERT IGNORE INTO \`${targetDb}\`.\`${table}\` (${columnList})
     SELECT ${selectList} FROM \`${sourceDb}\`.\`${table}\` ${where}`
  );
  return { table, copied: result.affectedRows };
}

async function seedCatalog(conn, { sourceDb, targetDb, storeId }) {
  const results = [];

  results.push(await cloneTable(conn, {
    sourceDb, targetDb, table: 'products', storeId,
    columns: ['store_id', 'item_code', 'name', 'hsn_code', 'description', 'category',
      'invoice_price', 'sale_price', 'grm_value', 'image_url', 'is_active', 'shelf_life_days'],
  }));

  results.push(await cloneTable(conn, {
    sourceDb, targetDb, table: 'decorations', storeId,
    columns: ['store_id', 'sku', 'name', 'category', 'cost', 'sale_price',
      'stock_quantity', 'image_url', 'description', 'is_active'],
    where: 'WHERE is_active = 1',
  }));

  results.push(await cloneTable(conn, {
    sourceDb, targetDb, table: 'tomorrow_ai_product_master', storeId,
    columns: ['store_id', 'product_id', 'name', 'category', 'size', 'variant',
      'price', 'item_type', 'ml_group_id', 'active', 'mapping_status'],
  }));

  results.push(await cloneTable(conn, {
    sourceDb, targetDb, table: 'tomorrow_ai_product_aliases', storeId,
    columns: ['store_id', 'product_id', 'historical_item_code', 'historical_name',
      'effective_from', 'effective_to'],
    where: `WHERE product_id IN (SELECT product_id FROM \`${targetDb}\`.\`tomorrow_ai_product_master\`)`,
  }));

  results.push(await cloneTable(conn, {
    sourceDb, targetDb, table: 'tomorrow_ai_events', storeId,
    columns: ['store_id', 'event_name', 'event_type', 'event_date', 'year', 'description',
      'is_fixed_date', 'status'],
  }));

  return results;
}

async function resolveSeedSource(explicit) {
  const requested = explicit || process.env.PROVISION_SEED_STORE || 'R3309';
  if (!requested || requested === 'none') return null;

  const asId = parseInt(requested, 10);
  const store = Number.isFinite(asId) && String(asId) === String(requested).trim()
    ? await registry.getStoreById(asId)
    : await registry.getStoreByCode(requested);
  if (!store) {
    logger.warn(`[provisioning] seed source "${requested}" not found; skipping catalog clone`);
    return null;
  }
  if (!store.db_name) {
    logger.warn(`[provisioning] seed source "${requested}" has no database; skipping catalog clone`);
    return null;
  }
  return store;
}

/**
 * Provision one store.
 *
 * @param {object} options
 * @param {string} options.storeCode        e.g. "R3311"
 * @param {string} [options.storeName]
 * @param {string} [options.username]       defaults to the store code
 * @param {string} [options.password]       generated when omitted
 * @param {string|number} [options.seedFrom] reference store (defaults to PROVISION_SEED_STORE)
 * @param {boolean} [options.seedCatalog=true]
 * @param {boolean} [options.activate=true]
 */
async function provisionStore(options = {}) {
  if (!registry.isMultiMode()) {
    throw new ProvisioningError(
      'Provisioning requires TENANCY_MODE=multi_db and an initialised registry. Run bootstrap-registry.js first.',
      409
    );
  }

  const storeCode = normalizeStoreCode(options.storeCode);
  if (!storeCode) throw new ProvisioningError('store_code is required');

  const dbName = storeDbNameFor(storeCode);
  const storeName = options.storeName || storeCode;
  const username = options.username || storeCode;
  const password = options.password || generatePassword();
  const generatedPassword = !options.password;

  let store = await registry.getStoreByCode(storeCode, { fresh: true });

  if (store && store.db_status === 'ready' && !options.force) {
    return {
      created: false,
      store,
      credentials: null,
      message: `Store ${storeCode} is already provisioned`,
    };
  }

  if (!store) {
    const [result] = await registry.execute(
      `INSERT INTO stores (store_code, store_name, db_name, status, db_status)
       VALUES (?, ?, ?, 'provisioning', 'pending')`,
      [storeCode, storeName, dbName]
    );
    store = await registry.getStoreById(result.insertId, { fresh: true });
    registry.invalidateStore(result.insertId);
  } else {
    await registry.execute(
      `UPDATE stores SET db_name = ?, store_name = ?, status = 'provisioning', db_status = 'pending', db_error = NULL
        WHERE id = ?`,
      [dbName, storeName, store.id]
    );
    registry.invalidateStore(store);
    store = await registry.getStoreById(store.id, { fresh: true });
  }

  const conn = await openAdminConnection(process.env.DB_REGISTRY_NAME || 'bakery_registry');

  try {
    logger.info(`[provisioning] ${storeCode}: creating database ${dbName}`);
    await ensureDatabase(conn, dbName);

    logger.info(`[provisioning] ${storeCode}: applying schema template (store_id=${store.id})`);
    await applySchemaTemplate(conn, dbName, store.id);

    let seedReport = [];
    if (options.seedCatalog !== false) {
      const source = await resolveSeedSource(options.seedFrom);
      if (source && source.db_name !== dbName) {
        logger.info(`[provisioning] ${storeCode}: cloning catalog from ${source.store_code} (${source.db_name})`);
        seedReport = await seedCatalog(conn, {
          sourceDb: source.db_name,
          targetDb: dbName,
          storeId: store.id,
        });
      }
    }

    await registry.execute(
      `UPDATE stores
          SET status = ?, db_status = 'ready', db_error = NULL, provisioned_at = NOW()
        WHERE id = ?`,
      [options.activate === false ? 'inactive' : 'active', store.id]
    );
    registry.invalidateStore(store);

    let user = null;
    if (username) {
      user = await upsertStoreUser({
        storeId: store.id,
        username,
        password,
        role: 'store_manager',
        mustChangePassword: Boolean(generatedPassword),
      });
    }

    await registry.recordAudit({
      action: 'store.provisioned',
      entity: 'store',
      entityId: store.id,
      storeId: store.id,
      actorUsername: options.requestedBy || 'system',
      detail: { storeCode, dbName, seeded: seedReport },
    });

    const fresh = await registry.getStoreById(store.id, { fresh: true });

    return {
      created: true,
      store: fresh,
      user,
      credentials: generatedPassword ? { username, password } : null,
      seedReport,
    };
  } catch (error) {
    logger.error(`[provisioning] ${storeCode} failed:`, error.message);
    try {
      await registry.execute(
        `UPDATE stores SET db_status = 'failed', db_error = ?, status = 'provisioning' WHERE id = ?`,
        [String(error.message).slice(0, 2000), store.id]
      );
      registry.invalidateStore(store);
    } catch (updateError) {
      logger.error('[provisioning] failed to record failure:', updateError.message);
    }
    throw error;
  } finally {
    await conn.end().catch(() => {});
  }
}

async function upsertStoreUser({ storeId, username, password, role = 'store_manager', mustChangePassword = false }) {
  const hashed = await bcrypt.hash(password, 12);
  const [existing] = await registry.execute('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);

  if (existing.length) {
    await registry.execute(
      `UPDATE users SET password = ?, role = ?, store_id = ?, is_active = 1, must_change_password = ? WHERE id = ?`,
      [hashed, role, storeId, mustChangePassword ? 1 : 0, existing[0].id]
    );
    return { id: existing[0].id, username, role, store_id: storeId, rotated: true };
  }

  const [result] = await registry.execute(
    `INSERT INTO users (username, password, role, store_id, is_active, must_change_password)
     VALUES (?, ?, ?, ?, 1, ?)`,
    [username, hashed, role, storeId, mustChangePassword ? 1 : 0]
  );
  return { id: result.insertId, username, role, store_id: storeId, rotated: false };
}

/**
 * Provision many stores. Sequential on purpose: 70 concurrent CREATE DATABASE
 * statements are a good way to hit a managed-MySQL lock timeout.
 */
async function provisionMany(rows, options = {}) {
  const results = [];
  for (const row of rows) {
    try {
      const result = await provisionStore({ ...options, ...row });
      results.push({ ok: true, storeCode: row.storeCode, ...result });
      logger.info(`[provisioning] ${row.storeCode}: OK`);
    } catch (error) {
      results.push({ ok: false, storeCode: row.storeCode, error: error.message });
      logger.error(`[provisioning] ${row.storeCode}: FAILED - ${error.message}`);
    }
  }
  return results;
}

async function dropStoreDatabase(storeCode) {
  if (!registry.isMultiMode()) throw new ProvisioningError('multi_db mode required', 409);
  const store = await registry.getStoreByCode(storeCode, { fresh: true });
  if (!store) throw new ProvisioningError(`Store ${storeCode} not found`, 404);

  const conn = await openAdminConnection(process.env.DB_REGISTRY_NAME || 'bakery_registry');
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${store.db_name}\``);
    await registry.execute(
      `UPDATE stores SET status = 'inactive', db_status = 'pending', provisioned_at = NULL WHERE id = ?`,
      [store.id]
    );
    registry.invalidateStore(store);
    await registry.recordAudit({
      action: 'store.database_dropped',
      entity: 'store',
      entityId: store.id,
      storeId: store.id,
      detail: { storeCode, dbName: store.db_name },
    });
    return { dropped: true, storeCode, dbName: store.db_name };
  } finally {
    await conn.end().catch(() => {});
  }
}

module.exports = {
  ProvisioningError,
  normalizeStoreCode,
  storeDbNameFor,
  generatePassword,
  provisionStore,
  provisionMany,
  upsertStoreUser,
  dropStoreDatabase,
  openAdminConnection,
  ensureDatabase,
  applySchemaTemplate,
  seedCatalog,
};
