// File: backend/config/tenantContext.js
//
// Request-scoped tenant context.
//
// Every authenticated request runs inside an AsyncLocalStorage frame that
// pins the request to exactly one store database. `config/database.js` reads
// this frame to pick the right pool, which means no controller has to change
// and no query can accidentally reach another tenant.

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

class TenantContextError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TenantContextError';
    this.statusCode = 500;
  }
}

function run(context, fn) {
  return storage.run(context, fn);
}

/** Run a background job pinned to a store. */
function runWithStore(store, fn) {
  if (!store || !store.dbName) {
    return Promise.reject(new TenantContextError('runWithStore requires { storeId, dbName }'));
  }
  return storage.run(
    {
      storeId: Number(store.storeId),
      storeCode: store.storeCode || null,
      dbName: store.dbName,
      role: store.role || 'system',
    },
    fn
  );
}

function get() {
  return storage.getStore() || null;
}

function getStoreId() {
  const ctx = storage.getStore();
  return ctx && ctx.storeId != null ? ctx.storeId : null;
}

function getDbName() {
  const ctx = storage.getStore();
  return ctx && ctx.dbName ? ctx.dbName : null;
}

module.exports = {
  run,
  runWithStore,
  get,
  getStoreId,
  getDbName,
  TenantContextError,
};
