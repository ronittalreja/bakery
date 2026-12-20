// Repair historical sale_items: recompute unit_price/total_price at the MRP
// effective on the sale date (latest stock_batches.invoice_date <= sale_date,
// fallback products.sale_price) and backfill sale_items.gst_rate from
// product_gst_history <= sale_date (fallback products.gst_rate).
// Also re-syncs sales.product_mrp_total and shifts total_amount by the delta.
//
// Usage:
//   node scripts/repairSaleItemPrices.js [--store=<id>] [--limit=N] [--dry-run]
//
// Idempotent — only writes rows that actually differ.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const { istToday } = require('../utils/businessDates');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const DRY_RUN = !!args['dry-run'];
const LIMIT = args.limit ? parseInt(args.limit, 10) : Infinity;
const STORE = args.store ? parseInt(args.store, 10) : null;

const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const LOG_FILE = path.join(__dirname, `sale-repair-log-${STAMP}.txt`);
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
const T = { sales: 0, itemsChecked: 0, priceFixed: 0, gstFilled: 0, salesAdjusted: 0, skipped: 0, errors: 0, current: '' };

const detail = (line) => {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  logStream.write(stamped + '\n');
  console.log(stamped);
};
const dstr = (d) => (d ? String(d).slice(0, 10) : null);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// ---- lookup tables ----------------------------------------------------------
// batchesByProduct: Map<productId, Map<storeId, [{invoice_date, sale_price}] sorted asc>>
let batchesByProduct = new Map();
// gstHistoryByProduct: Map<productId, [{effective_date, new_gst_rate}] sorted asc>>
let gstHistoryByProduct = new Map();
let productMap = new Map(); // id -> {sale_price, gst_rate}
let hasSaleItemGst = false;
let hasProductGst = false;

const loadLookups = async () => {
  // GST columns/tables may not exist on older databases — degrade gracefully.
  const [c1] = await db.execute(`SHOW COLUMNS FROM sale_items LIKE 'gst_rate'`);
  hasSaleItemGst = c1.length > 0;
  const [c2] = await db.execute(`SHOW COLUMNS FROM products LIKE 'gst_rate'`);
  hasProductGst = c2.length > 0;
  const [c3] = await db.execute(`SHOW TABLES LIKE 'product_gst_history'`);
  const hasGstHist = c3.length > 0;
  if (!hasGstHist) detail('product_gst_history missing — gst_rate backfill skipped');
  const [batches] = await db.execute(
    `SELECT product_id, store_id, invoice_date, sale_price FROM stock_batches WHERE sale_price IS NOT NULL`
  );
  batchesByProduct = new Map();
  for (const b of batches) {
    const key = `${b.product_id}|${b.store_id}`;
    if (!batchesByProduct.has(key)) batchesByProduct.set(key, []);
    batchesByProduct.get(key).push({ d: dstr(b.invoice_date), p: Number(b.sale_price) });
  }
  for (const arr of batchesByProduct.values()) arr.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  if (hasGstHist) {
    const [hist] = await db.execute(
      `SELECT product_id, effective_date, new_gst_rate FROM product_gst_history ORDER BY effective_date ASC, id ASC`
    );
    gstHistoryByProduct = new Map();
    for (const h of hist) {
      if (!gstHistoryByProduct.has(h.product_id)) gstHistoryByProduct.set(h.product_id, []);
      gstHistoryByProduct.get(h.product_id).push({ d: dstr(h.effective_date), r: h.new_gst_rate });
    }
  }

  const prodCols = hasProductGst ? 'id, sale_price, gst_rate' : 'id, sale_price';
  const [prods] = await db.execute(`SELECT ${prodCols} FROM products`);
  productMap = new Map(prods.map((p) => [p.id, p]));
  detail(`loaded ${batches.length} batches, ${prods.length} products (sale-item gst col: ${hasSaleItemGst}, product gst col: ${hasProductGst})`);
};

// Latest batch sale_price with invoice_date <= saleDate; fallback product.sale_price.
const effectiveMrp = (productId, storeId, saleDate) => {
  const arr = batchesByProduct.get(`${productId}|${storeId}`) || [];
  let found = null;
  for (const b of arr) { if (b.d <= saleDate) found = b.p; else break; }
  if (found !== null && found > 0) return found;
  const p = productMap.get(productId);
  return p ? Number(p.sale_price) : null;
};

// Latest gst history <= saleDate; fallback products.gst_rate.
const effectiveGst = (productId, saleDate) => {
  const arr = gstHistoryByProduct.get(productId) || [];
  let found = null;
  for (const h of arr) { if (h.d <= saleDate) found = h.r; else break; }
  if (found !== null && found !== undefined) return Number(found);
  const p = productMap.get(productId);
  return hasProductGst && p && p.gst_rate !== null && p.gst_rate !== undefined ? Number(p.gst_rate) : null;
};

const run = async () => {
  await loadLookups();
  const today = istToday();
  detail(`today (IST): ${today}   mode: ${DRY_RUN ? 'DRY-RUN' : 'LIVE'}`);

  let q = `SELECT id, store_id, sale_date, total_amount, product_mrp_total
           FROM sales WHERE DATE(sale_date) < ?`;
  const params = [today];
  if (STORE) { q += ' AND store_id = ?'; params.push(STORE); }
  q += ' ORDER BY sale_date ASC';
  const [sales] = await db.execute(q, params);
  detail(`${sales.length} past sales to check`);

  for (const sale of sales) {
    if (T.sales >= LIMIT) break;
    T.sales++;
    T.current = `sale ${sale.id} @ ${dstr(sale.sale_date)}`;
    const saleDate = dstr(sale.sale_date);
    try {
      const itemCols = hasSaleItemGst
        ? 'id, item_id, quantity, unit_price, total_price, gst_rate'
        : 'id, item_id, quantity, unit_price, total_price';
      const [items] = await db.execute(
        `SELECT ${itemCols} FROM sale_items
         WHERE sale_id = ? AND item_type = 'product'`,
        [sale.id]
      );
      let delta = 0;
      let newMrpTotal = 0;
      const updates = [];
      for (const it of items) {
        T.itemsChecked++;
        const qty = Number(it.quantity);
        const effMrp = effectiveMrp(it.item_id, sale.store_id, saleDate);
        const effGst = effectiveGst(it.item_id, saleDate);
        const newUnit = effMrp && effMrp > 0 ? effMrp : Number(it.unit_price);
        const newTotal = r2(newUnit * qty);
        const oldTotal = Number(it.total_price);
        newMrpTotal += newTotal;
        const priceDiff = r2(newTotal - oldTotal);
        if (priceDiff !== 0) delta += priceDiff;

        const sets = [];
        const vals = [];
        if (r2(newUnit) !== r2(it.unit_price) || r2(newTotal) !== r2(it.total_price)) {
          sets.push('unit_price = ?', 'total_price = ?');
          vals.push(newUnit, newTotal);
          T.priceFixed++;
          detail(`  sale ${sale.id} item ${it.id} (${it.item_id}): ${it.unit_price}x${qty}=${it.total_price} → ${newUnit}x${qty}=${newTotal} (sale ${saleDate})`);
        }
        if (hasSaleItemGst && effGst !== null && (it.gst_rate === null || Number(it.gst_rate) !== effGst)) {
          sets.push('gst_rate = ?');
          vals.push(effGst);
          T.gstFilled++;
        }
        if (sets.length) { sets.push('id = ?'); vals.push(it.id); updates.push({ sql: `UPDATE sale_items SET ${sets.join(', ')} WHERE id = ?`, vals }); }
      }

      // Re-sync sale-level totals when prices moved
      const oldMrp = Number(sale.product_mrp_total || 0);
      const mrpChanged = r2(newMrpTotal) !== r2(oldMrp);
      if (mrpChanged || Math.abs(delta) > 0.001) {
        const newTotal = r2(Number(sale.total_amount || 0) + delta);
        if (!DRY_RUN) {
          await db.execute(
            `UPDATE sales SET product_mrp_total = ?, total_amount = ? WHERE id = ?`,
            [r2(newMrpTotal), newTotal, sale.id]
          );
        }
        T.salesAdjusted++;
        detail(`  sale ${sale.id}: mrp_total ${oldMrp} → ${r2(newMrpTotal)}, total_amount → ${newTotal}${DRY_RUN ? ' (dry)' : ''}`);
      }

      if (!DRY_RUN) {
        for (const u of updates) await db.execute(u.sql, u.vals);
      } else if (updates.length) {
        detail(`  (dry) would update ${updates.length} sale_items rows for sale ${sale.id}`);
      }
    } catch (e) {
      T.errors++;
      detail(`  sale ${sale.id} failed: ${e.message}`);
    }
    if (T.sales % 50 === 0) detail(`… ${T.sales} sales processed`);
  }

  detail('\n=== DONE ===');
  detail(JSON.stringify({ ...T, current: undefined }, null, 2));
  if (DRY_RUN) detail('(dry-run — no rows were modified)');
  console.log(`\nDone. Log: ${LOG_FILE}`);
  logStream.end();
  process.exit(0);
};

run().catch((e) => {
  detail(`FATAL: ${e.stack || e.message}`);
  logStream.end();
  console.error(e);
  process.exit(1);
});
