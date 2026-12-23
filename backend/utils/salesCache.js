// File: backend/utils/salesCache.js
// Short-TTL memo cache for computeSalesForDate results.
// Keyed "storeId:YYYY-MM-DD". 30s staleness is the accepted tradeoff —
// writers (invoice/credit-note/ROS uploads) call invalidate* on commit.

const TTL_MS = 30 * 1000;
const cache = new Map(); // key -> { t: timestamp, v: result }

const sweep = () => {
  const now = Date.now();
  for (const [k, e] of cache) {
    if (now - e.t > TTL_MS) cache.delete(k);
  }
};

const get = (key) => {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() - e.t > TTL_MS) {
    cache.delete(key);
    return null;
  }
  return e.v;
};

const set = (key, value) => {
  if (cache.size > 1000) sweep();
  cache.set(key, { t: Date.now(), v: value });
};

// Invalidate a single business date for a store
const invalidateDate = (storeId, date) => {
  cache.delete(`${storeId}:${date}`);
};

// Invalidate every cached date for a store (credit notes can retroactively
// change ANY past date's sales via the originalDate = return_date - shelf_life
// attribution, so per-date invalidation is not sufficient for them)
const invalidateStore = (storeId) => {
  const prefix = `${storeId}:`;
  for (const k of cache.keys()) {
    if (k.startsWith(prefix)) cache.delete(k);
  }
};

module.exports = { get, set, invalidateDate, invalidateStore, TTL_MS };
