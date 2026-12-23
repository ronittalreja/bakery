// Taxation reporting — GST-wise purchase/sales registers for CAs.
// Read-only aggregation; does NOT affect any existing flows.
//
// Conventions:
//   - Purchase side: invoice_items.taxable_value / gst_rate / gst_amount
//     (populated on upload going forward; historical rows may be NULL →
//     reported in a separate "pending" bucket, never guessed).
//   - Credit notes: JSON items carry taxable / taxRate / amount(gst).
//   - Sales side: sold items are derived EXACTLY like the Sales Timeline page
//     (getSalesByDate) — invoice_items minus credit-note deductions attributed
//     to the original invoice date (return_date - shelf_life_days), valued at
//     the MRP formula ceil(rate*1.33) rounded up to nearest 5. GST is backed
//     out of that MRP using the product's gst_rate (0/5/18/… slabs).
//     Packing-material-category products are excluded (not revenue).
//   - Unmatched credit-note items are emitted as NEGATIVE sales rows.
//   - CGST/SGST are shown as a 50/50 split of GST (intra-state assumption);
//     the raw gst_amount is always authoritative.

const db = require('../config/database');
const { resolveStoreId } = require('../utils/storeScope');
const { istDateString, addDays } = require('../utils/businessDates');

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

// Period bounds as business dates 'YYYY-MM-DD' (for credit-note lookback window)
const periodBounds = (p) => {
  const pad = (n) => String(n).padStart(2, '0');
  const start = p.m ? `${p.y}-${pad(p.m)}-01` : `${p.y}-01-01`;
  const end = p.m
    ? `${p.y}-${pad(p.m)}-${pad(new Date(Date.UTC(p.y, p.m, 0)).getUTCDate())}`
    : `${p.y}-12-31`;
  return { start, end };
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

// GST rate per item_code for a store — fallback when products.gst_rate is null.
// Canonical source: products.gst_rate (kept current by invoice uploads,
// history in product_gst_history). Fallback: modal invoice_items.gst_rate.
const productRateMap = async (storeId) => {
  const map = new Map();
  const [prods] = await db.execute(
    `SELECT item_code, gst_rate FROM products
     WHERE gst_rate IS NOT NULL AND item_code IS NOT NULL`
  );
  for (const r of prods) map.set(r.item_code, Number(r.gst_rate));
  // Merge modal invoice_items.gst_rate for item_codes the products table
  // doesn't cover — products.gst_rate still wins where present. Item codes
  // are a shared catalog, so purchase evidence from ANY store counts.
  const [rows] = await db.execute(
    `SELECT item_code, gst_rate, COUNT(*) c FROM invoice_items
     WHERE gst_rate IS NOT NULL AND item_code IS NOT NULL
     GROUP BY item_code, gst_rate ORDER BY item_code, c DESC`
  );
  for (const r of rows) {
    if (!map.has(r.item_code)) map.set(r.item_code, Number(r.gst_rate));
  }
  return map;
};

// ---------------------------------------------------------------------------
// Sold-items engine — mirrors salesController.getSalesByDate, aggregated over a
// whole period instead of a single day.
//
// Returns rows: { invoice_number, date, name, item_code, qty, gross, rate }
//   qty   = sold qty (invoiced − credited, credit attributed to original
//           invoice date = return_date − shelf_life_days)
//   gross = MRP-incl-tax value  (computeMrp(invoice rate) * qty)
//   rate  = GST % (products.gst_rate → modal invoice_items.gst_rate → null)
// Credit-note items that match no invoice item in the period are returned
// separately as `unmatchedCn` with qty already negative.
// ---------------------------------------------------------------------------
const computeMrp = (invoicePrice) => {
  const roundUpToNearest5 = (value) => {
    const remainder = value % 5;
    return remainder === 0 ? value : value + (5 - remainder);
  };
  return roundUpToNearest5(Math.ceil(Number(invoicePrice) * 1.33));
};

// GST rate history per item_code (shared catalog — any store's invoice
// evidence applies). Returns rateAtDate(code, 'YYYY-MM-DD'): the rate in
// effect on that date — newest change on/before it, or the old rate before
// the first recorded change. Changes apply from that day forward.
const buildRateResolver = async () => {
  const [gstHist] = await db.execute(
    `SELECT item_code, old_gst_rate, new_gst_rate,
            DATE_FORMAT(effective_date, '%Y-%m-%d') eff
     FROM product_gst_history
     ORDER BY item_code, effective_date, id`
  );
  const histByCode = new Map();
  for (const h of gstHist) {
    if (!h.item_code) continue;
    if (!histByCode.has(h.item_code)) histByCode.set(h.item_code, []);
    histByCode.get(h.item_code).push({
      eff: h.eff,
      rate: h.new_gst_rate === null ? null : Number(h.new_gst_rate),
      old: h.old_gst_rate === null ? null : Number(h.old_gst_rate),
    });
  }
  return (code, dateStr) => {
    const arr = code ? histByCode.get(code) : undefined;
    if (!arr || !arr.length || !dateStr) return undefined;
    let rate;
    for (const h of arr) {
      if (h.eff <= dateStr) rate = h.rate;
      else break;
    }
    if (rate !== undefined) return rate;
    return arr[0].old !== null ? arr[0].old : undefined;
  };
};

const computePeriodSoldItems = async (storeId, p) => {
  const { start, end } = periodBounds(p);
  // CN return dates that could attribute back into the period:
  // originalDate = returnDate - shelfLife, so returnDate ∈ [periodStart, periodEnd + maxSL].
  // 400-day buffer comfortably covers any shelf life.
  const cnEnd = (() => {
    const d = new Date(`${end}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 400);
    return d.toISOString().slice(0, 10);
  })();

  // Products: name/item_code → category, shelf life, gst rate
  const [products] = await db.execute(
    `SELECT item_code, name, category, sale_price, shelf_life_days, gst_rate
     FROM products`
  );
  const productMap = new Map();
  const productByCode = new Map();
  for (const pr of products) {
    const info = {
      category: pr.category,
      item_code: pr.item_code,
      shelf_life_days: pr.shelf_life_days,
      gst_rate: pr.gst_rate === null || pr.gst_rate === undefined ? null : Number(pr.gst_rate),
    };
    productMap.set(pr.name, info);
    if (pr.item_code) productByCode.set(pr.item_code, info);
  }
  const rateMap = await productRateMap(storeId);
  const rateAtDate = await buildRateResolver();

  // Invoices + items in period
  const invCond = p.m ? 'AND MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?' : 'AND YEAR(i.invoice_date) = ?';
  const invParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
  const [invoices] = await db.execute(
    `SELECT i.id, i.invoice_number, i.invoice_date FROM invoices i WHERE i.store_id = ? ${invCond}`,
    invParams
  );
  const invIds = invoices.map(i => i.id);
  let itemRows = [];
  if (invIds.length) {
    // chunk IN clause to stay under packet limits
    for (let i = 0; i < invIds.length; i += 500) {
      const chunk = invIds.slice(i, i + 500);
      const [rows] = await db.execute(
        `SELECT ii.invoice_id, ii.item_name, ii.item_code, ii.qty, ii.rate, ii.total
         FROM invoice_items ii WHERE ii.invoice_id IN (${chunk.map(() => '?').join(',')})`,
        chunk
      );
      itemRows = itemRows.concat(rows);
    }
  }
  const invById = new Map(invoices.map(i => [i.id, i]));
  const itemsByInvoice = new Map();
  for (const it of itemRows) {
    if (!itemsByInvoice.has(it.invoice_id)) itemsByInvoice.set(it.invoice_id, []);
    itemsByInvoice.get(it.invoice_id).push(it);
  }

  // Credit notes whose return date could attribute into the period
  const [cnRows] = await db.execute(
    `SELECT id, credit_note_number, date, return_date, items FROM credit_notes
     WHERE store_id = ? AND DATE(COALESCE(return_date, date)) BETWEEN ? AND ?`,
    [storeId, start, cnEnd]
  );

  const isValidDateStr = (s) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(`${s}T00:00:00`));

  // Build CN deduction entries (same attribution as getSalesByDate)
  const cnEntries = [];
  for (const cn of cnRows) {
    let cnItems;
    try { cnItems = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items; } catch { continue; }
    if (!Array.isArray(cnItems)) continue;
    const cnReturnDate = istDateString(cn.return_date || cn.date) || null;

    for (const item of cnItems) {
      const key = item.itemCode || item.description || item.item_name || item.name;
      if (!key) continue;
      const productInfo = productMap.get(key) || productByCode.get(key)
        || productMap.get(item.description) || productByCode.get(item.description);
      const sl = productInfo ? Number(productInfo.shelf_life_days) : NaN;
      const shelfLife = Number.isFinite(sl) && sl > 0 ? sl : NaN;

      const returnDate = isValidDateStr(item.returnDate)
        ? item.returnDate
        : (isValidDateStr(cnReturnDate) ? cnReturnDate : null);

      let originalDate = returnDate;
      if (Number.isFinite(shelfLife) && isValidDateStr(returnDate)) {
        try { originalDate = addDays(returnDate, -shelfLife); } catch { originalDate = returnDate; }
      }
      if (!isValidDateStr(originalDate)) continue;
      if (originalDate < start || originalDate > end) continue; // can't deduct period sales

      cnEntries.push({
        key,
        itemName: item.description || item.name || item.item_name || key,
        originalDate,
        quantity: Number(item.quantity) || 0,
        rate: Number(item.rate) || 0,
        taxRate: item.taxRate ?? item.gstRate ?? null,
        matched: false,
      });
    }
  }

  const rows = [];
  for (const inv of invoices) {
    const invDate = istDateString(inv.invoice_date);
    if (!invDate) continue;
    for (const item of itemsByInvoice.get(inv.id) || []) {
      const key = item.item_name;
      const productInfo = productMap.get(key);
      if (!productInfo) continue;                    // not a sellable product
      if (productInfo.category === 'packing_material') continue;

      let matching = cnEntries.filter(e => e.key === key && e.originalDate === invDate);
      if (!matching.length && productInfo.item_code) {
        matching = cnEntries.filter(e => e.key === productInfo.item_code && e.originalDate === invDate);
      }
      const creditQty = matching.reduce((s, e) => s + e.quantity, 0);
      if (creditQty > 0) matching.forEach(e => { e.matched = true; });

      const soldQty = Math.max(0, (Number(item.qty) || 0) - creditQty);
      if (soldQty <= 0) continue;

      const mrp = computeMrp(item.rate);
      const gross = mrp * soldQty;
      const rate = rateAtDate(productInfo.item_code, invDate)
        ?? productInfo.gst_rate
        ?? (productInfo.item_code ? rateMap.get(productInfo.item_code) ?? null : null);

      rows.push({
        invoice_number: inv.invoice_number,
        date: invDate,
        name: item.item_name,
        item_code: item.item_code || productInfo.item_code || null,
        qty: soldQty,
        gross,
        rate,
      });
    }
  }

  // Unmatched CN items → negative sales rows (sales returned w/o matching invoice)
  const unmatchedCn = [];
  for (const e of cnEntries) {
    if (e.matched || e.quantity <= 0) continue;
    const productInfo = productMap.get(e.key) || productByCode.get(e.key);
    if (productInfo?.category === 'packing_material') continue;
    const unitValue = e.rate > 0 ? e.rate : computeMrp(e.rate);
    unmatchedCn.push({
      invoice_number: null,
      date: e.originalDate,
      name: e.itemName,
      item_code: null,
      qty: -e.quantity,
      gross: -unitValue * e.quantity,
      rate: e.taxRate ?? rateAtDate(productInfo?.item_code, e.originalDate) ?? productInfo?.gst_rate ?? null,
    });
  }

  return { rows: rows.concat(unmatchedCn), invoiceCount: invoices.length };
};

// Bucket sold-item rows by GST rate (MRP inclusive → back tax out)
const salesBucketsFromRows = (rows) => {
  const map = new Map();
  for (const r of rows) {
    const key = bucketKey(r.rate);
    const gross = Number(r.gross) || 0;
    const rate = key === 'pending' ? null : Number(key);
    const taxable = rate === null ? null : rate > 0 ? gross / (1 + rate / 100) : gross;
    const gst = taxable === null ? null : gross - taxable;
    if (!map.has(key)) map.set(key, { rate: key, taxable: 0, gst: 0, gross: 0, items: 0 });
    const b = map.get(key);
    if (taxable === null) {
      b.gross += gross;
    } else {
      b.taxable += taxable; b.gst += gst; b.gross += gross;
    }
    b.items += 1;
  }
  return [...map.values()].sort((a, b) => {
    if (a.rate === 'pending') return 1;
    if (b.rate === 'pending') return -1;
    return a.rate - b.rate;
  });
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
    // Per-item rows so a NULL gst_rate can fall back to the rate in effect on
    // the invoice date (history → modal), same chain as the sales side.
    // `total` is GST-inclusive, so taxable/GST are backed out when the row
    // predates the tax columns but the rate is known.
    const rateAtDate = await buildRateResolver();
    const rateMap = await productRateMap(storeId);
    const [purchaseItemRows] = await db.execute(
      `SELECT ii.item_code, ii.taxable_value, ii.gst_rate, ii.gst_amount, ii.total,
              DATE_FORMAT(i.invoice_date, '%Y-%m-%d') inv_date
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE ii.store_id = ? ${dateCond}`,
      dateParams
    );
    const purchaseRows = purchaseItemRows.map((r) => {
      const gross = Number(r.total) || 0;
      const rate = r.gst_rate === null || r.gst_rate === undefined
        ? (rateAtDate(r.item_code, r.inv_date) ?? rateMap.get(r.item_code) ?? null)
        : Number(r.gst_rate);
      let taxable = r.taxable_value === null || r.taxable_value === undefined ? null : Number(r.taxable_value);
      let gst = r.gst_amount === null || r.gst_amount === undefined ? null : Number(r.gst_amount);
      if (rate === 0) {
        // At 0% GST the invoice line total IS the taxable value by definition —
        // stored taxable_value/gst_amount are parser-derived and corrupt on
        // some rows, so don't trust them here.
        taxable = gross;
        gst = 0;
      } else if ((taxable === null || gst === null) && rate !== null) {
        taxable = rate > 0 ? gross / (1 + rate / 100) : gross;
        gst = gross - taxable;
      }
      return { gst_rate: rate, taxable: taxable ?? 0, gst: gst ?? 0, gross, item_count: 1 };
    });
    const purchaseBuckets = buildBuckets(purchaseRows, 'gross', 'taxable', 'gst');

    // ---- Purchase returns (credit notes) — JSON items, negative ----
    const cnDateCond = p.m ? 'AND MONTH(COALESCE(return_date, date)) = ? AND YEAR(COALESCE(return_date, date)) = ?' : 'AND YEAR(COALESCE(return_date, date)) = ?';
    const cnParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
    const [cnRows] = await db.execute(
      `SELECT items, DATE_FORMAT(COALESCE(return_date, date), '%Y-%m-%d') cn_date
       FROM credit_notes WHERE store_id = ? ${cnDateCond}`,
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
        const rate = it.taxRate ?? it.gstRate
          ?? rateAtDate(it.itemCode, row.cn_date)
          ?? rateMap.get(it.itemCode)
          ?? null;
        const key = bucketKey(rate);
        if (!cnMap.has(key)) cnMap.set(key, { rate: key, taxable: 0, gst: 0, gross: 0, items: 0 });
        const b = cnMap.get(key);
        const cGross = Number(it.total ?? it.amount) || 0;
        let cTaxable = Number(it.taxable);
        let cGst = Number(it.amount ?? it.gstAmount);
        if (rate === 0) {
          cTaxable = cGross;
          cGst = 0;
        } else if ((!Number.isFinite(cTaxable) || !Number.isFinite(cGst)) && rate !== null && cGross) {
          cTaxable = rate > 0 ? cGross / (1 + rate / 100) : cGross;
          cGst = cGross - cTaxable;
        }
        b.taxable += cTaxable || 0;
        b.gst += cGst || 0;
        // CN item `total` is unreliable (MRP vs credited value mismatch) —
        // Total column must always equal Taxable + GST.
        b.gross += Number.isFinite(cTaxable) && Number.isFinite(cGst) ? cTaxable + cGst : cGross;
        b.items += 1;
      }
    }
    const creditNoteBuckets = [...cnMap.values()].sort((a, b) => {
      if (a.rate === 'pending') return 1;
      if (b.rate === 'pending') return -1;
      return a.rate - b.rate;
    });

    // ---- Sales: same sold-items source as the Sales Timeline page ----
    const { rows: soldRows } = await computePeriodSoldItems(storeId, p);
    const salesBuckets = salesBucketsFromRows(soldRows);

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

// GET /api/taxation/export?register=purchase|sales|all — CSV download
const exportTaxation = async (req, res) => {
  try {
    const p = periodFilter(req);
    if (p.error) return res.status(400).json({ success: false, error: p.error });
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ success: false, error: 'Store not resolved' });
    const register = ['purchase', 'sales', 'all', 'purchase-returns'].includes(req.query.register) ? req.query.register : 'all';

    const dateCond = p.m ? 'AND MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?' : 'AND YEAR(i.invoice_date) = ?';
    const dateParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];

    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    // Dates are stored UTC but business dates are IST — render in IST
    const csvDate = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
    const lines = [];
    lines.push(`Taxation Report — Store ${storeId} — ${p.label}`);
    lines.push('');

    const needPurchase = register === 'purchase' || register === 'all';
    const needCnItems = register === 'purchase' || register === 'all' || register === 'purchase-returns';
    const needSales = register === 'sales' || register === 'all';

    // ---- Purchase register (+ credit-note items for purchase/all/purchase-returns) ----
    if (needPurchase || needCnItems) {
      const rateAtDate = await buildRateResolver();
      const rateMap = await productRateMap(storeId);
      // Credit-note items in the same period (negative rows)
      const cnDateCond = p.m ? 'AND MONTH(COALESCE(return_date, date)) = ? AND YEAR(COALESCE(return_date, date)) = ?' : 'AND YEAR(COALESCE(return_date, date)) = ?';
      const cnParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
      const [cnRows] = await db.execute(
        `SELECT credit_note_number, COALESCE(return_date, date) cn_date, items FROM credit_notes
         WHERE store_id = ? ${cnDateCond}`,
        cnParams
      );
      const cnItemRows = [];
      for (const cn of cnRows) {
        let items = cn.items;
        if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
        if (!Array.isArray(items)) continue;
        const cnDateStr = istDateString(cn.cn_date);
        for (const it of items) {
          const cRate = it.taxRate ?? it.gstRate
            ?? rateAtDate(it.itemCode, cnDateStr)
            ?? rateMap.get(it.itemCode)
            ?? null;
          const cGross = Number(it.total ?? it.amount) || 0;
          let cTaxable = Number(it.taxable);
          let cGst = Number(it.amount ?? it.gstAmount);
          if (cRate === 0) {
            cTaxable = cGross;
            cGst = 0;
          } else if ((!Number.isFinite(cTaxable) || !Number.isFinite(cGst)) && cRate !== null && cGross) {
            cTaxable = cRate > 0 ? cGross / (1 + cRate / 100) : cGross;
            cGst = cGross - cTaxable;
          }
          cnItemRows.push({
            cn: cn.credit_note_number,
            date: cn.cn_date,
            code: it.itemCode || it.code || '',
            name: it.description || it.name || it.item_name || '',
            qty: -(Number(it.quantity) || 0),
            taxable: -(cTaxable || 0),
            rate: cRate,
            gst: -(cGst || 0),
          });
        }
      }

      if (needPurchase) {
        const [purchaseRows] = await db.execute(
          `SELECT i.invoice_number, i.invoice_date, ii.sl_no, ii.item_code, ii.item_name, ii.hsn_code,
                  ii.qty, ii.uom, ii.rate, ii.total, ii.taxable_value, ii.gst_rate, ii.gst_amount
           FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
           WHERE ii.store_id = ? ${dateCond}
           ORDER BY i.invoice_date, i.invoice_number, ii.sl_no`,
          dateParams
        );

        lines.push('PURCHASE REGISTER (inward supplies)');
        lines.push('Invoice No,Date,Sl,Item Code,Description,HSN,Qty,UOM,Gross,Taxable,GST%,CGST,SGST,Total GST');
        for (const r of purchaseRows) {
          const gross = Number(r.total) || 0;
          const rate = r.gst_rate === null || r.gst_rate === undefined
            ? (rateAtDate(r.item_code, istDateString(r.invoice_date)) ?? rateMap.get(r.item_code) ?? null)
            : Number(r.gst_rate);
          let taxable = r.taxable_value === null || r.taxable_value === undefined ? null : Number(r.taxable_value);
          let gst = r.gst_amount === null || r.gst_amount === undefined ? null : Number(r.gst_amount);
          if (rate === 0) {
            taxable = gross;
            gst = 0;
          } else if ((taxable === null || gst === null) && rate !== null) {
            taxable = rate > 0 ? gross / (1 + rate / 100) : gross;
            gst = gross - taxable;
          }
          lines.push([
            esc(r.invoice_number), csvDate(r.invoice_date), r.sl_no, esc(r.item_code), esc(r.item_name),
            esc(r.hsn_code), r.qty, esc(r.uom), gross.toFixed(2),
            taxable === null ? '' : taxable.toFixed(2), rate ?? '',
            ((gst || 0) / 2).toFixed(2), ((gst || 0) / 2).toFixed(2), (gst || 0).toFixed(2),
          ].join(','));
        }
      }
      if (cnItemRows.length) {
        lines.push('');
        lines.push('CREDIT NOTE ITEMS (purchase returns — negative)');
        lines.push('Credit Note,Date,Item Code,Description,Qty,Taxable,GST%,CGST,SGST,Total GST');
        for (const r of cnItemRows) {
          lines.push([
            esc(r.cn), csvDate(r.date), esc(r.code), esc(r.name), r.qty,
            r.taxable.toFixed(2), r.rate ?? '',
            (r.gst / 2).toFixed(2), (r.gst / 2).toFixed(2), r.gst.toFixed(2),
          ].join(','));
        }
      }
      lines.push('');
    }

    // ---- Sales register — sold items per Sales Timeline logic ----
    if (needSales) {
      const { rows: soldRows } = await computePeriodSoldItems(storeId, p);
      lines.push('SALES REGISTER (outward supplies — MRP incl. tax)');
      lines.push('Date,Invoice,Item,Item Code,Qty,MRP Gross,Taxable,GST%,CGST,SGST,Total GST');
      for (const r of soldRows) {
        const gross = Number(r.gross) || 0;
        const rate = r.rate === null || r.rate === undefined ? null : Number(r.rate);
        const taxable = rate === null ? null : rate > 0 ? gross / (1 + rate / 100) : gross;
        const gst = taxable === null ? 0 : gross - taxable;
        lines.push([
          r.date || '', esc(r.invoice_number || ''), esc(r.name), esc(r.item_code || ''),
          r.qty, gross.toFixed(2), taxable === null ? '' : taxable.toFixed(2), rate ?? '',
          (gst / 2).toFixed(2), (gst / 2).toFixed(2), gst.toFixed(2),
        ].join(','));
      }
      lines.push('');
    }

    // ---- Expenses (informational) ----
    if (register === 'all') {
      const eDateCond = p.m ? 'AND MONTH(expense_date) = ? AND YEAR(expense_date) = ?' : 'AND YEAR(expense_date) = ?';
      const eParams = p.m ? [storeId, p.m, p.y] : [storeId, p.y];
      const [expRows] = await db.execute(
        `SELECT expense_date, category, description, amount FROM expenses
         WHERE store_id = ? ${eDateCond} ORDER BY expense_date`,
        eParams
      );
      if (expRows.length) {
        lines.push('EXPENSES (non-GST, informational)');
        lines.push('Date,Category,Description,Amount');
        for (const r of expRows) {
          lines.push([csvDate(r.expense_date), esc(r.category), esc(r.description), Number(r.amount || 0).toFixed(2)].join(','));
        }
        lines.push('');
      }
    }

    const fname = `taxation-${register}-${storeId}-${p.label}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send('﻿' + lines.join('\n'));
  } catch (error) {
    console.error('Taxation export error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { getTaxationSummary, exportTaxation, computePeriodSoldItems, salesBucketsFromRows };
