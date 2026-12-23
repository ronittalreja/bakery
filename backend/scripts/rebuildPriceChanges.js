// Rebuild product_price_changes CHRONOLOGICALLY from invoice_items + invoices.
//
// WHY: during bulk upload, insertInvoiceRecord compares each invoice's rate to the
// product's CURRENT price — with concurrent/out-of-order file processing that
// "old price" is whatever loaded last, not the previous invoice's price.
// This script recomputes the true price timeline per item_code ordered by
// invoice_date, then resets products.invoice_price/sale_price to the LATEST
// invoice's values (what POS sales should charge today).
//
// Run AFTER all bulkUploadFRESH<year>.js runs complete.
//
// Usage: node scripts/rebuildPriceChanges.js [store_id]
//   default store_id = 1 (R3309). Add --dry-run to preview without writing.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../config/database');

const storeId = parseInt(process.argv[2] || process.env.STORE_ID || '1', 10);
const dryRun = process.argv.includes('--dry-run');

// Same formula as invoiceController.computeMrp
const roundUpToNearest5 = (v) => { const r = v % 5; return r === 0 ? v : v + (5 - r); };
const computeMrp = (p) => roundUpToNearest5(Math.ceil(p * 1.33));
const computeGrm = (p) => Number((p * 0.15).toFixed(2));

// MySQL DATE comes back as a local-midnight Date (or string) - format safely
const toDateStr = (d) => {
  if (!d) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

async function main() {
  console.log(`REBUILD PRICE CHANGES — store_id=${storeId}${dryRun ? ' (DRY RUN)' : ''}\n`);

  // 1. Pull every invoice line for this store, ordered per item by date
  const [rows] = await db.execute(
    `SELECT ii.item_code, ii.item_name, ii.rate,
            i.id AS invoice_id, i.invoice_number, i.invoice_date
     FROM invoice_items ii
     JOIN invoices i ON ii.invoice_id = i.id
     WHERE i.store_id = ?
     ORDER BY ii.item_code, i.invoice_date, i.id, ii.sl_no`,
    [storeId]
  );
  console.log(`Loaded ${rows.length} invoice line items`);

  // 2. Walk each item's timeline; a change = rate differs from previous observation
  const changes = [];
  const latestByItem = new Map(); // item_code -> {rate, name, invoice_id, invoice_number, invoice_date}
  let prevCode = null;
  let prev = null;

  for (const r of rows) {
    const rate = Number(r.rate);
    if (!Number.isFinite(rate) || rate <= 0) continue;

    if (r.item_code !== prevCode) {
      prevCode = r.item_code;
      prev = null;
    }

    latestByItem.set(r.item_code, {
      rate,
      name: r.item_name,
      invoice_id: r.invoice_id,
      invoice_number: r.invoice_number,
      invoice_date: r.invoice_date,
    });

    if (prev && Number(prev.rate) !== rate) {
      changes.push({
        item_code: r.item_code,
        item_name: r.item_name,
        old_invoice_price: Number(prev.rate),
        new_invoice_price: rate,
        old_sale_price: computeMrp(Number(prev.rate)),
        new_sale_price: computeMrp(rate),
        invoice_id: r.invoice_id,
        invoice_number: r.invoice_number,
        effective_date: toDateStr(r.invoice_date),
      });
    }
    prev = r;
  }

  console.log(`Detected ${changes.length} price changes across ${latestByItem.size} items`);

  // 3. Product lookup for product_id
  const [products] = await db.execute('SELECT id, item_code FROM products');
  const productIdByCode = new Map(products.map(p => [p.item_code, p.id]));

  if (dryRun) {
    console.log('\nSample changes:');
    changes.slice(0, 10).forEach(c =>
      console.log(`  ${c.item_code} ${c.item_name}: ₹${c.old_invoice_price} → ₹${c.new_invoice_price} @ ${c.effective_date} (${c.invoice_number})`)
    );
    console.log(`\nWould update ${latestByItem.size} product prices to latest invoice values.`);
    process.exit(0);
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    await conn.execute('DELETE FROM product_price_changes WHERE store_id = ?', [storeId]);

    for (const c of changes) {
      await conn.execute(
        `INSERT INTO product_price_changes
         (store_id, product_id, item_code, item_name, old_invoice_price, new_invoice_price,
          old_sale_price, new_sale_price, invoice_id, invoice_number, effective_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [storeId, productIdByCode.get(c.item_code) || null, c.item_code, c.item_name,
         c.old_invoice_price, c.new_invoice_price, c.old_sale_price, c.new_sale_price,
         c.invoice_id, c.invoice_number, c.effective_date]
      );
    }

    // 4. Reset product prices to the latest invoice's values
    let productsUpdated = 0;
    for (const [code, latest] of latestByItem) {
      const [r] = await conn.execute(
        `UPDATE products
         SET invoice_price = ?, sale_price = ?, grm_value = ?, updated_at = NOW()
         WHERE item_code = ?`,
        [latest.rate, computeMrp(latest.rate), computeGrm(latest.rate), code]
      );
      productsUpdated += r.affectedRows;
    }

    // 5. Backfill stock_batches prices from invoice_items (batches inserted before
    //    the price columns existed have NULLs - derive from the invoice line)
    const [nullBatches] = await conn.execute(
      `SELECT sb.id, ii.rate
       FROM stock_batches sb
       JOIN invoices i ON sb.invoice_reference = i.invoice_number AND sb.store_id = i.store_id
       JOIN invoice_items ii ON ii.invoice_id = i.id
       JOIN products p ON p.item_code = ii.item_code AND p.id = sb.product_id
       WHERE sb.store_id = ? AND sb.invoice_price IS NULL`,
      [storeId]
    );
    let batchesFilled = 0;
    for (const b of nullBatches) {
      const rate = Number(b.rate);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      await conn.execute(
        'UPDATE stock_batches SET invoice_price = ?, sale_price = ? WHERE id = ?',
        [rate, computeMrp(rate), b.id]
      );
      batchesFilled++;
    }

    await conn.commit();
    console.log(`\nDone.`);
    console.log(`  price_changes rows written: ${changes.length}`);
    console.log(`  products price-reset: ${productsUpdated} rows`);
    console.log(`  stock_batches price-backfilled: ${batchesFilled} rows`);
    console.log(`  -> invoices with price changes: ${new Set(changes.map(c => c.invoice_id)).size}`);
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    process.exit(0);
  }
}

main().catch(e => { console.error('FAILED:', e); process.exit(1); });
