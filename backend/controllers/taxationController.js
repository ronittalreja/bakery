// Taxation reporting — GST-wise purchase/sales registers for CAs.
// Read-only aggregation; does NOT affect any existing flows.
//
// Conventions:
//   - Purchase side: invoice_items.taxable_value / gst_rate / gst_amount
//     (populated on upload going forward; historical rows may be NULL →
//     reported in a separate "pending" bucket, never guessed).
//   - Credit notes: JSON items carry taxable / taxRate / amount(gst).
//   - Sales side: sale_items MRP is tax-INCLUSIVE → taxable = gross/(1+rate),
//     gst = gross - taxable. Rate comes from the product's purchase GST rate
//     (modal invoice_items.gst_rate per item_code); unrated items are bucketed
//     separately. Packing material is excluded (not revenue).
//   - CGST/SGST are shown as a 50/50 split of GST (intra-state assumption);
//     the raw gst_amount is always authoritative.

const db = require('../config/database');
const { resolveStoreId } = require('../utils/storeScope');

const PACKING_RE = /(pack|polythene|cover\s*film|butter\s*paper|carry\s*bag)/i;

const periodFilter = (req) => {
  const { month, year } = req.query;
  // Accept: month=YYYY-MM, month=YYYY-all, month=MM + year, month=all + year
  let y = null, m = null, fullYear = false;
  if (month && /^\d{4}-\d{2}$/.test(month)) { [y, m] = month.split('-').map(Number); }
  else if (month && /^\d{4}-all$/.test(month)) { y = parseInt(month.slice(0, 4), 10); fullYear = true; }
  else if (month === 'all' && year) { y = parseInt(year, 10); fullYear = true; }
  else if (month && year) { m = parseInt(month, 10); y = parseInt(year, 10); }
  if (!y || (m !== null && (m < 1 || m > 12))) {
    return { error: 'Invalid period — use month=YYYY-MM or month=YYYY-all' };
  }
  return { y, m: fullYear ? null : m, label: fullYear ? `${y}` : `${y}-${String(m).padStart(2, '0')}` };
};

const bucketKey = (rate) => (rate === null || rate === undefined ? 'pending' : Number(rate));

const rateLabel = (rate) => (rate === 'pending' ? 'Pending (no GST data)' : `${rate}%`);

const buildBuckets = (rows, grossExpr, taxableExpr, gstExpr) => {
  const map = new Map();
  for (const r of rows) {
    const key = bucketKey(r.gst_rate);
    if (!map.has(key)) map.set(key, { rate: key, taxable: 0, gst: 0, gross: 0, items: 0 });
    const b = map.get(key);
    b.taxable += Number(r[taxableExpr]) || 0;
    b.gst += Number(r[gstExpr]) || 0;
    b.gross += Number(r[grossExpr]) || 0;
    b.items += Number(r.item_count) || 0;
  }
  return [...map.values()].sort((a, b) => {
    if (a.rate === 'pending') return 1;
    if (b.rate === 'pending') return -1;
    return a.rate - b.rate;
  });
};

const totals = (buckets) => buckets.reduce(
  (t, b) => ({ taxable: t.taxable + b.taxable, gst: t.gst + b.gst, gross: t.gross + b.gross, items: t.items + b.items }),
  { taxable: 0, gst: 0, gross: 0, items: 0 }
);

// GST rate per item_code for a store (sales side mapping).
// Canonical source: products.gst_rate (kept current by invoice uploads,
// history in product_gst_history). Fallback: modal invoice_items.gst_rate.
const productRateMap = async (storeId) => {
  const map = new Map();
  const [prods] = await db.execute(
    `SELECT item_code, gst_rate FROM products
     WHERE store_id = ? AND gst_rate IS NOT NULL AND item_code IS NOT NULL`,
    [storeId]
  );
  for (const r of prods) map.set(r.item_code, Number(r.gst_rate));
  if (map.size === 0) {
    const [rows] = await db.execute(
      `SELECT item_code, gst_rate, COUNT(*) c FROM invoice_items
       WHERE store_id = ? AND gst_rate IS NOT NULL AND item_code IS NOT NULL
       GROUP BY item_code, gst_rate ORDER BY item_code, c DESC`,
      [storeId]
    );
    for (const r of rows) {
      if (!map.has(r.item_code)) map.set(r.item_code, Number(r.gst_rate));
    }
  }
  return map;
};

const getTaxationSummary = async (req, res) => {
  try {
    const p = periodFilter(req);
    if (p.error) return res.status(400).json({ success: false, error: p.error });
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ success: false, error: 'Store not resolved' });

    const dateCond = p.m ? 'AND MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?' : 'AND YEAR(i.invoice_date) = ?';
    const dateParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];

    // ---- Purchases (all items incl. packing) ----
    const [purchaseRows] = await db.execute(
      `SELECT ii.gst_rate,
              SUM(COALESCE(ii.taxable_value, 0)) taxable,
              SUM(COALESCE(ii.gst_amount, 0)) gst,
              SUM(COALESCE(ii.total, 0)) gross,
              COUNT(*) item_count
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE ii.store_id = ? ${dateCond}
       GROUP BY ii.gst_rate`,
      dateParams
    );
    const purchaseBuckets = buildBuckets(purchaseRows, 'gross', 'taxable', 'gst');

    // ---- Purchase returns (credit notes) — JSON items, negative ----
    const cnDateCond = p.m ? 'AND MONTH(COALESCE(return_date, date)) = ? AND YEAR(COALESCE(return_date, date)) = ?' : 'AND YEAR(COALESCE(return_date, date)) = ?';
    const cnParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
    const [cnRows] = await db.execute(
      `SELECT items FROM credit_notes WHERE store_id = ? ${cnDateCond}`,
      cnParams
    );
    const cnMap = new Map();
    let cnCount = 0;
    for (const row of cnRows) {
      let items = row.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (!Array.isArray(items)) continue;
      cnCount++;
      for (const it of items) {
        const rate = it.taxRate ?? it.gstRate ?? null;
        const key = bucketKey(rate);
        if (!cnMap.has(key)) cnMap.set(key, { rate: key, taxable: 0, gst: 0, gross: 0, items: 0 });
        const b = cnMap.get(key);
        b.taxable += Number(it.taxable) || 0;
        b.gst += Number(it.amount ?? it.gstAmount) || 0;
        b.gross += Number(it.total ?? it.amount) || 0;
        b.items += 1;
      }
    }
    const creditNoteBuckets = [...cnMap.values()].sort((a, b) => {
      if (a.rate === 'pending') return 1;
      if (b.rate === 'pending') return -1;
      return a.rate - b.rate;
    });

    // ---- Sales (MRP inclusive; packing excluded) ----
    const rateMap = await productRateMap(storeId);
    const sDateCond = p.m ? 'AND MONTH(s.sale_date) = ? AND YEAR(s.sale_date) = ?' : 'AND YEAR(s.sale_date) = ?';
    const sParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
    const [saleRows] = await db.execute(
      `SELECT si.item_id, si.name, p.item_code, si.quantity, si.unit_price, si.total_price, si.gst_rate
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.item_id
       WHERE s.store_id = ? ${sDateCond}`,
      sParams
    );
    const saleMap = new Map();
    for (const r of saleRows) {
      const name = String(r.name || '');
      if (PACKING_RE.test(name)) continue; // packing isn't revenue
      const rate = r.gst_rate !== null && r.gst_rate !== undefined
        ? Number(r.gst_rate)
        : (r.item_code ? rateMap.get(r.item_code) ?? null : null);
      const key = bucketKey(rate);
      const gross = Number(r.total_price) || (Number(r.unit_price) || 0) * (Number(r.quantity) || 0);
      const taxable = rate && rate > 0 ? gross / (1 + rate / 100) : (rate === 0 ? gross : null);
      const gst = taxable === null ? null : gross - taxable;
      if (!saleMap.has(key)) saleMap.set(key, { rate: key, taxable: 0, gst: 0, gross: 0, items: 0 });
      const b = saleMap.get(key);
      if (taxable === null) {
        b.gross += gross; // unrated: gross known, tax unknown
      } else {
        b.taxable += taxable; b.gst += gst; b.gross += gross;
      }
      b.items += 1;
    }
    const salesBuckets = [...saleMap.values()].sort((a, b) => {
      if (a.rate === 'pending') return 1;
      if (b.rate === 'pending') return -1;
      return a.rate - b.rate;
    });

    // ---- Expenses (informational, non-GST) ----
    const eDateCond = p.m ? 'AND MONTH(expense_date) = ? AND YEAR(expense_date) = ?' : 'AND YEAR(expense_date) = ?';
    const eParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
    const [expRows] = await db.execute(
      `SELECT category, SUM(amount) total, COUNT(*) cnt FROM expenses
       WHERE store_id = ? ${eDateCond} GROUP BY category ORDER BY total DESC`,
      eParams
    );

    const purchaseTotals = totals(purchaseBuckets);
    const cnTotals = totals(creditNoteBuckets);
    const salesTotals = totals(salesBuckets);

    res.json({
      success: true,
      period: p.label,
      store_id: storeId,
      purchase: {
        buckets: purchaseBuckets,
        creditNotes: { buckets: creditNoteBuckets, count: cnCount },
        net: {
          taxable: purchaseTotals.taxable - cnTotals.taxable,
          gst: purchaseTotals.gst - cnTotals.gst,
          gross: purchaseTotals.gross - cnTotals.gross,
        },
        totals: purchaseTotals,
      },
      sales: { buckets: salesBuckets, totals: salesTotals },
      expenses: {
        total: expRows.reduce((s, r) => s + Number(r.total), 0),
        byCategory: expRows.map((r) => ({ category: r.category || 'Other', total: Number(r.total), count: r.cnt })),
      },
    });
  } catch (error) {
    console.error('Taxation summary error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// GET /api/taxation/export — CSV download (purchases + sales + CN + expenses)
const exportTaxation = async (req, res) => {
  try {
    const p = periodFilter(req);
    if (p.error) return res.status(400).json({ success: false, error: p.error });
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ success: false, error: 'Store not resolved' });

    const dateCond = p.m ? 'AND MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?' : 'AND YEAR(i.invoice_date) = ?';
    const dateParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];

    const [purchaseRows] = await db.execute(
      `SELECT i.invoice_number, i.invoice_date, ii.sl_no, ii.item_code, ii.item_name, ii.hsn_code,
              ii.qty, ii.uom, ii.rate, ii.total, ii.taxable_value, ii.gst_rate, ii.gst_amount
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE ii.store_id = ? ${dateCond}
       ORDER BY i.invoice_date, i.invoice_number, ii.sl_no`,
      dateParams
    );

    const rateMap = await productRateMap(storeId);
    const sDateCond = p.m ? 'AND MONTH(s.sale_date) = ? AND YEAR(s.sale_date) = ?' : 'AND YEAR(s.sale_date) = ?';
    const sParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
    const [saleRows] = await db.execute(
      `SELECT s.sale_date, si.name, p.item_code, si.quantity, si.unit_price, si.total_price, si.gst_rate
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.item_id
       WHERE s.store_id = ? ${sDateCond}
       ORDER BY s.sale_date`,
      sParams
    );

    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    // Dates are stored UTC but business dates are IST — render in IST
    const csvDate = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
    const lines = [];
    lines.push(`Taxation Report — Store ${storeId} — ${p.label}`);
    lines.push('');
    lines.push('PURCHASE REGISTER (inward supplies)');
    lines.push('Invoice No,Date,Sl,Item Code,Description,HSN,Qty,UOM,Gross,Taxable,GST%,CGST,SGST,Total GST');
    for (const r of purchaseRows) {
      const gst = Number(r.gst_amount) || 0;
      lines.push([
        esc(r.invoice_number), csvDate(r.invoice_date), r.sl_no, esc(r.item_code), esc(r.item_name),
        esc(r.hsn_code), r.qty, esc(r.uom), r.total, r.taxable_value, r.gst_rate,
        (gst / 2).toFixed(2), (gst / 2).toFixed(2), gst.toFixed(2),
      ].join(','));
    }
    lines.push('');
    lines.push('SALES REGISTER (outward supplies — MRP incl. tax, packing excluded)');
    lines.push('Date,Item,Item Code,Qty,MRP Gross,Taxable,GST%,CGST,SGST,Total GST');
    for (const r of saleRows) {
      const name = String(r.name || '');
      if (PACKING_RE.test(name)) continue;
      const rate = r.gst_rate !== null && r.gst_rate !== undefined
        ? Number(r.gst_rate)
        : (r.item_code ? rateMap.get(r.item_code) ?? null : null);
      const gross = Number(r.total_price) || (Number(r.unit_price) || 0) * (Number(r.quantity) || 0);
      const taxable = rate && rate > 0 ? gross / (1 + rate / 100) : (rate === 0 ? gross : null);
      const gst = taxable === null ? 0 : gross - taxable;
      lines.push([
        csvDate(r.sale_date), esc(r.name), esc(r.item_code || ''), r.quantity,
        gross.toFixed(2), taxable === null ? '' : taxable.toFixed(2), rate ?? '',
        (gst / 2).toFixed(2), (gst / 2).toFixed(2), gst.toFixed(2),
      ].join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="taxation-${storeId}-${p.label}.csv"`);
    res.send('﻿' + lines.join('\n'));
  } catch (error) {
    console.error('Taxation export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { getTaxationSummary, exportTaxation };
