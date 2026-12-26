const logger = require('../utils/logger').createLogger('tomorrowAIController');
// Tomorrow AI Controller
// Handles data sync from invoice/CRDR to Tomorrow AI tables
// Does NOT modify existing invoice/CRDR tables

const db = require('../config/database');
const { istDateString, addDays: addDaysIST } = require('../utils/businessDates');

// ---------- Shared credit-note deduction helpers (same logic as salesController) ----------

// Credit note dates are stored as UTC timestamps (18:30Z = midnight IST next day).
// Convert to the business (IST) date. Item-level returnDate is already 'YYYY-MM-DD'.
function toBusinessDate(v) {
  return istDateString(v);
}

function addDays(dateStr, days) {
  return addDaysIST(dateStr, days);
}

function isValidDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(`${s}T00:00:00`));
}

// Product lookups for matching CN itemCodes/descriptions to invoice item names
// Products are a global catalog shared across all stores
async function getProductLookups(connection) {
  const [products] = await connection.execute(
    `SELECT item_code, name, shelf_life_days FROM products WHERE is_active = 1`
  );

  const byName = new Map();
  const byCode = new Map();
  products.forEach(p => {
    const info = { item_code: p.item_code, name: p.name, shelf_life_days: p.shelf_life_days };
    byName.set(p.name, info);
    if (p.item_code) byCode.set(p.item_code, info);
  });
  return { byName, byCode };
}

// Build credit note deduction entries attributed to their ORIGINAL invoice date:
// originalDate = credit note return date - shelf life (products.shelf_life_days only;
// item.sl in credit note JSON is a line number, not shelf life)
// Returns Map<originalDate, Array<{key, itemName, quantity}>>
function buildCreditNoteDeductions(creditNotes, productsByName, productsByCode) {
  const byDate = new Map();

  for (const cn of creditNotes) {
    let cnItems;
    try {
      cnItems = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
    } catch (e) {
      continue;
    }
    if (!Array.isArray(cnItems)) continue;

    const cnReturnDate = toBusinessDate(cn.return_date || cn.date || cn.returnDate || cn.cn_date);

    for (const item of cnItems) {
      const key = item.itemCode || item.description || item.item_name || item.name;
      if (!key) continue;

      const productInfo = productsByName.get(key) || productsByCode.get(key)
        || productsByName.get(item.description) || productsByCode.get(item.description);

      // NOTE: item.sl is a line number, NOT shelf life - only products.shelf_life_days counts
      const prodSL = productInfo ? Number(productInfo.shelf_life_days) : NaN;
      const shelfLife = Number.isFinite(prodSL) && prodSL > 0 ? prodSL : NaN;

      const returnDate = isValidDateStr(item.returnDate) ? item.returnDate : cnReturnDate;

      let originalDate = returnDate;
      if (Number.isFinite(shelfLife) && isValidDateStr(returnDate)) {
        try {
          originalDate = addDays(returnDate, -shelfLife);
        } catch (e) {
          originalDate = returnDate;
        }
      }
      if (!isValidDateStr(originalDate)) continue;

      if (!byDate.has(originalDate)) byDate.set(originalDate, []);
      byDate.get(originalDate).push({
        key,
        itemName: item.description || item.name || item.item_name || key,
        quantity: Number(item.quantity) || 0
      });
    }
  }

  return byDate;
}

// Total credit qty for an invoice item on a given sale date.
// Matches CN entries by invoice item name, CN item name, or product item_code.
function creditQtyForItem(itemName, saleDate, deductionsByDate, productsByName) {
  const entries = deductionsByDate.get(saleDate);
  if (!entries || entries.length === 0) return 0;

  const productInfo = productsByName.get(itemName);
  const itemCode = productInfo ? productInfo.item_code : null;

  let qty = 0;
  for (const e of entries) {
    if (e.key === itemName || e.itemName === itemName || (itemCode && e.key === itemCode)) {
      qty += e.quantity;
    }
  }
  return qty;
}

/**
 * Sync invoice/CRDR data to Tomorrow AI daily_sales table for ONE store+date.
 * Shared by the HTTP endpoint and the automated daily cron job.
 * Returns sync stats; throws on failure.
 */
async function syncStoreSalesForDate(storeId, requestedDate) {
  const syncDate = requestedDate || toBusinessDate(new Date());
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    logger.debug(`Starting sync for date: ${syncDate}, store_id: ${storeId}`);

    // 1. Fetch invoice items for the date from existing invoices table - filter by store_id
    const [invoiceItems] = await connection.execute(
      `SELECT 
        DATE(i.invoice_date) as sale_date,
        ii.item_name,
        ii.qty,
        i.id as invoice_id
       FROM invoices i
       JOIN invoice_items ii ON i.id = ii.invoice_id
       WHERE DATE(i.invoice_date) = ? AND i.store_id = ?`,
      [syncDate, storeId]
    );

    logger.debug(`Found ${invoiceItems.length} invoice items for ${syncDate}`);

    // 2. Fetch credit notes that could map to this date (return date on/after it) - filter by store_id
    const [creditNotes] = await connection.execute(
      `SELECT 
        id,
        items,
        return_date,
        date as cn_date
       FROM credit_notes
       WHERE store_id = ? AND (DATE(COALESCE(return_date, date)) >= ? OR DATE(date) = ?)`,
      [storeId, syncDate, syncDate]
    );

    logger.debug(`Found ${creditNotes.length} credit notes for ${syncDate}`);

    // 3. Product lookups for item_code/name matching
    const { byName: productsByName, byCode: productsByCode } = await getProductLookups(connection, storeId);

    // 4. Build credit note deductions attributed to their ORIGINAL invoice dates
    const deductionsByDate = buildCreditNoteDeductions(creditNotes, productsByName, productsByCode);
    logger.debug(`Credit note entries for ${syncDate}: ${(deductionsByDate.get(syncDate) || []).length}`);

    // 5. Calculate net sales (invoice - credit notes on their original invoice date)
    // Aggregate invoice qty per item across ALL invoices for the date first,
    // then subtract the credit qty once - items on multiple invoices must all count
    const invoiceQtyByItem = new Map();
    for (const invoiceItem of invoiceItems) {
      const itemName = invoiceItem.item_name;
      invoiceQtyByItem.set(itemName, (invoiceQtyByItem.get(itemName) || 0) + (Number(invoiceItem.qty) || 0));
    }

    const netSalesMap = new Map();
    for (const [itemName, invoiceQty] of invoiceQtyByItem) {
      const creditNoteQty = creditQtyForItem(itemName, syncDate, deductionsByDate, productsByName);
      const netQty = Math.max(0, invoiceQty - creditNoteQty);

      if (netQty > 0) {
        netSalesMap.set(itemName, netQty);
      }
    }

    logger.debug(`Calculated net sales for ${netSalesMap.size} unique items`);

    // 5. Map item names to ml_group_id using product_master and aliases
    // Check aliases first for renamed items, then product_master
    let recordsInserted = 0;
    let skippedProducts = 0;
    let aliasMatches = 0;

    for (const [itemName, netQty] of netSalesMap) {
      let mlGroupId = null;

      // First check if item name has an alias (join with product_master to get ml_group_id)
      const [aliases] = await connection.execute(
        `SELECT pm.ml_group_id 
         FROM tomorrow_ai_product_aliases pa
         JOIN tomorrow_ai_product_master pm ON pa.product_id = pm.product_id
         WHERE pa.historical_item_code = ? OR pa.historical_name = ?`,
        [itemName, itemName]
      );

      if (aliases.length > 0) {
        mlGroupId = aliases[0].ml_group_id;
        aliasMatches++;
      } else {
        // Check if product exists in product_master
        const [existingProducts] = await connection.execute(
          `SELECT ml_group_id FROM tomorrow_ai_product_master WHERE name = ?`,
          [itemName]
        );

        if (existingProducts.length > 0) {
          mlGroupId = existingProducts[0].ml_group_id;
        }
      }

      // Skip if product doesn't exist in master, has no alias, or is pending ('0')
      if (!mlGroupId || mlGroupId === '0') {
        skippedProducts++;
        continue;
      }

      // Insert or update daily_sales with store_id
      await connection.execute(
        `INSERT INTO tomorrow_ai_daily_sales 
         (sale_date, ml_group_id, actual_sales, is_shop_open, store_id)
         VALUES (?, ?, ?, TRUE, ?)
         ON DUPLICATE KEY UPDATE
         actual_sales = VALUES(actual_sales),
         updated_at = CURRENT_TIMESTAMP`,
        [syncDate, mlGroupId, netQty, storeId]
      );
      recordsInserted++;
    }

    logger.debug(`Sync: ${recordsInserted} inserted, ${aliasMatches} matched via aliases, ${skippedProducts} skipped (not in product_master)`);

    // 6. Log the sync
    await connection.execute(
      `INSERT INTO tomorrow_ai_sync_log 
       (sync_date, sync_type, records_processed, status, completed_at)
       VALUES (?, 'INCREMENTAL', ?, 'SUCCESS', NOW())`,
      [syncDate, recordsInserted]
    );

    await connection.commit();

    logger.debug(`✓ Sync completed: ${recordsInserted} records processed`);

    return {
      date: syncDate,
      recordsProcessed: recordsInserted,
      invoiceItems: invoiceItems.length,
      creditNotes: creditNotes.length
    };

  } catch (error) {
    if (connection) await connection.rollback();
    logger.error('Error syncing sales to Tomorrow AI:', error);

    // Log the failure
    if (connection) {
      await connection.execute(
        `INSERT INTO tomorrow_ai_sync_log
         (sync_date, sync_type, records_processed, status, error_message, completed_at)
         VALUES (?, 'INCREMENTAL', 0, 'FAILED', ?, NOW())`,
        [syncDate, error.message]
      );
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

// HTTP wrapper: POST /api/tomorrow-ai/sync { date? }
async function syncSalesToTomorrowAI(req, res) {
  try {
    const data = await syncStoreSalesForDate(req.user?.store_id, req.body?.date);
    res.json({
      success: true,
      message: 'Sales data synced to Tomorrow AI successfully',
      data
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * Full historical sync - syncs all historical invoice/CRDR data
 * This should be run once to populate initial data
 * Resumes from where it left off if interrupted
 * Uses bulk operations for speed (minutes instead of hours)
 */
async function bulkHistoricalSyncForStore(storeId) {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    logger.debug('Starting full historical sync (bulk mode)...');
    logger.debug(`Syncing for store_id: ${storeId}`);

    // Get all invoice dates - filter by store_id
    const [dates] = await connection.execute(
      `SELECT DISTINCT DATE(invoice_date) as sale_date
       FROM invoices
       WHERE invoice_date IS NOT NULL AND store_id = ?
       ORDER BY sale_date DESC`,
      [storeId]
    );

    logger.debug(`Found ${dates.length} unique dates to sync`);

    // Get count of total synced dates for this store
    const [countResult] = await connection.execute(
      `SELECT COUNT(DISTINCT sale_date) as count
       FROM tomorrow_ai_daily_sales
       WHERE store_id = ?`,
      [storeId]
    );
    logger.debug('Total synced dates count for store:', countResult[0].count);

    let datesToSync;
    let fullSyncedDateSet = new Set();

    // If table is empty, we need to sync all dates
    if (countResult[0].count === 0) {
      logger.debug('tomorrow_ai_daily_sales table is empty, syncing all dates');
      datesToSync = dates;
    } else {
      // Get ALL synced dates for this store for proper comparison
      const [allSyncedDates] = await connection.execute(
        `SELECT DISTINCT sale_date FROM tomorrow_ai_daily_sales WHERE store_id = ?`,
        [storeId]
      );

      allSyncedDates.forEach(d => {
        fullSyncedDateSet.add(toBusinessDate(d.sale_date));
      });

      logger.debug(`Found ${fullSyncedDateSet.size} total dates already synced`);
      logger.debug('Synced dates sample:', Array.from(fullSyncedDateSet).slice(0, 5));

      // Filter out already synced dates
      datesToSync = dates.filter(
        d => !fullSyncedDateSet.has(toBusinessDate(d.sale_date))
      );
    }

    logger.debug(`Need to sync ${datesToSync.length} dates`);

    if (datesToSync.length === 0) {
      await connection.commit();
      return {
        datesProcessed: 0,
        totalRecords: 0,
        skippedProducts: 0,
        aliasMatches: 0,
        alreadySynced: fullSyncedDateSet?.size || 0
      };
    }

    // BULK SYNC: Fetch all data at once
    logger.debug('Fetching all invoice items in bulk...');
    const dateStrings = datesToSync.map(d => toBusinessDate(d.sale_date));

    const placeholders = dateStrings.map(() => '?').join(',');
    const [invoiceItems] = await connection.execute(
      `SELECT
        DATE(i.invoice_date) as sale_date,
        ii.item_name,
        ii.qty
       FROM invoices i
       JOIN invoice_items ii ON i.id = ii.invoice_id
       WHERE DATE(i.invoice_date) IN (${placeholders}) AND i.store_id = ?`,
      [...dateStrings, storeId]
    );

    logger.debug(`Fetched ${invoiceItems.length} invoice items`);

    // Fetch ALL credit notes for the store - deductions are attributed to the
    // original invoice date (return date - shelf life), which can precede the
    // credit note's own date, so we cannot filter by the synced dates
    logger.debug('Fetching all credit notes in bulk...');
    const [creditNotes] = await connection.execute(
      `SELECT id, items, return_date, date as cn_date
       FROM credit_notes
       WHERE store_id = ?`,
      [storeId]
    );

    logger.debug(`Fetched ${creditNotes.length} credit notes`);

    // Product lookups for item_code/name matching
    const { byName: productsByName, byCode: productsByCode } = await getProductLookups(connection, storeId);

    // Build credit note deductions keyed by ORIGINAL invoice date
    const deductionsByDate = buildCreditNoteDeductions(creditNotes, productsByName, productsByCode);
    logger.debug(`Credit note deduction dates: ${deductionsByDate.size}`);

    // Aggregate invoice qty per item per date across ALL invoices first,
    // then subtract credit qty once per item per date
    const invoiceQtyByDate = new Map(); // dateStr -> Map(itemName -> qty)
    for (const invoiceItem of invoiceItems) {
      const dateStr = toBusinessDate(invoiceItem.sale_date);
      const itemName = invoiceItem.item_name;

      if (!invoiceQtyByDate.has(dateStr)) {
        invoiceQtyByDate.set(dateStr, new Map());
      }
      const dateMap = invoiceQtyByDate.get(dateStr);
      dateMap.set(itemName, (dateMap.get(itemName) || 0) + (Number(invoiceItem.qty) || 0));
    }

    // Calculate net sales by date
    const netSalesByDate = new Map();
    for (const [dateStr, itemQtyMap] of invoiceQtyByDate) {
      for (const [itemName, invoiceQty] of itemQtyMap) {
        const creditNoteQty = creditQtyForItem(itemName, dateStr, deductionsByDate, productsByName);
        const netQty = Math.max(0, invoiceQty - creditNoteQty);

        if (netQty > 0) {
          if (!netSalesByDate.has(dateStr)) {
            netSalesByDate.set(dateStr, new Map());
          }
          netSalesByDate.get(dateStr).set(itemName, netQty);
        }
      }
    }

    // Get all aliases and products in bulk
    logger.debug('Fetching product mappings in bulk...');
    const [aliases] = await connection.execute(
      `SELECT
        pa.historical_item_code,
        pa.historical_name,
        pm.ml_group_id
       FROM tomorrow_ai_product_aliases pa
       JOIN tomorrow_ai_product_master pm ON pa.product_id = pm.product_id`
    );

    const [products] = await connection.execute(
      `SELECT name, ml_group_id FROM tomorrow_ai_product_master`
    );

    // Build lookup maps
    const aliasMap = new Map();
    aliases.forEach(a => {
      aliasMap.set(a.historical_item_code, a.ml_group_id);
      aliasMap.set(a.historical_name, a.ml_group_id);
    });

    const productMap = new Map();
    products.forEach(p => {
      productMap.set(p.name, p.ml_group_id);
    });

    logger.debug(`Loaded ${aliases.length} aliases, ${products.length} products`);

    // Prepare bulk insert
    const bulkInserts = [];
    let skippedProducts = 0;
    let aliasMatches = 0;

    for (const [dateStr, salesMap] of netSalesByDate) {
      for (const [itemName, netQty] of salesMap) {
        let mlGroupId = null;

        // Check aliases first
        if (aliasMap.has(itemName)) {
          mlGroupId = aliasMap.get(itemName);
          aliasMatches++;
        } else if (productMap.has(itemName)) {
          mlGroupId = productMap.get(itemName);
        }

        if (mlGroupId && mlGroupId !== '0') {
          bulkInserts.push([dateStr, mlGroupId, netQty, 1, storeId]); // 1 for is_shop_open, add storeId
        } else {
          skippedProducts++;
        }
      }
    }

    logger.debug(`Prepared ${bulkInserts.length} records for bulk insert`);

    // Bulk insert in batches of 1000
    const batchSize = 1000;
    let insertedCount = 0;

    for (let i = 0; i < bulkInserts.length; i += batchSize) {
      const batch = bulkInserts.slice(i, i + batchSize);
      const values = batch.map(() => '(?, ?, ?, ?, ?)').join(',');
      const flatParams = batch.flat();

      await connection.execute(
        `INSERT INTO tomorrow_ai_daily_sales (sale_date, ml_group_id, actual_sales, is_shop_open, store_id)
         VALUES ${values}
         ON DUPLICATE KEY UPDATE
         actual_sales = VALUES(actual_sales)`,
        flatParams
      );

      insertedCount += batch.length;
      logger.debug(`Bulk insert progress: ${insertedCount}/${bulkInserts.length} records`);
    }

    await connection.commit();

    logger.debug(`✓ Bulk sync completed: ${insertedCount} records, ${aliasMatches} matched via aliases, ${skippedProducts} skipped`);

    return {
      datesProcessed: datesToSync.length,
      totalRecords: insertedCount,
      skippedProducts,
      aliasMatches,
      alreadySynced: countResult[0].count
    };

  } catch (error) {
    if (connection) await connection.rollback();
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

async function fullHistoricalSync(req, res) {
  try {
    const stats = await bulkHistoricalSyncForStore(req.user?.store_id);
    res.json({
      success: true,
      message: 'Bulk historical sync completed',
      data: stats
    });
  } catch (error) {
    logger.error('Error in bulk historical sync:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

// Rebuild tomorrow_ai_daily_sales for every active store so newly created /
// regrouped / approved products get their full sales history mapped to the
// current ml_group_ids. Deletes each store's derived rows, then re-runs the
// bulk historical sync (rebuilds from invoices + credit notes).
// Runs as a BACKGROUND job - the HTTP request returns immediately and the
// frontend polls /sync/all-stores/status, so no proxy timeout can kill it.
const allStoresSyncState = {
  status: 'idle', // idle | running | done | error
  startedAt: null,
  finishedAt: null,
  totalStores: 0,
  completedStores: 0,
  failedStores: 0,
  currentStore: null,
  results: [],
  error: null,
};
let allStoresSyncRunning = false;

async function runAllStoresSync() {
  allStoresSyncState.status = 'running';
  allStoresSyncState.startedAt = new Date().toISOString();
  allStoresSyncState.finishedAt = null;
  allStoresSyncState.completedStores = 0;
  allStoresSyncState.failedStores = 0;
  allStoresSyncState.currentStore = null;
  allStoresSyncState.results = [];
  allStoresSyncState.error = null;

  try {
    const [stores] = await db.execute(
      "SELECT id, store_code FROM stores WHERE status = 'active'"
    );
    allStoresSyncState.totalStores = stores.length;

    for (const store of stores) {
      allStoresSyncState.currentStore = store.store_code;
      try {
        await db.execute(
          'DELETE FROM tomorrow_ai_daily_sales WHERE store_id = ?', [store.id]);
        const stats = await bulkHistoricalSyncForStore(store.id);
        allStoresSyncState.results.push({ store_id: store.id, store_code: store.store_code, ...stats });
        allStoresSyncState.completedStores++;
      } catch (e) {
        logger.error(`[tomorrow-ai-sync-all] store ${store.store_code} failed:`, e.message);
        allStoresSyncState.results.push({ store_id: store.id, store_code: store.store_code, error: e.message });
        allStoresSyncState.failedStores++;
      }
    }
    allStoresSyncState.status = allStoresSyncState.failedStores > 0 && allStoresSyncState.completedStores === 0 ? 'error' : 'done';
  } catch (e) {
    logger.error('Error in all-stores sync:', e);
    allStoresSyncState.status = 'error';
    allStoresSyncState.error = e.message;
  } finally {
    allStoresSyncState.currentStore = null;
    allStoresSyncState.finishedAt = new Date().toISOString();
    allStoresSyncRunning = false;
  }
}

async function syncAllStoresHistorical(req, res) {
  if (allStoresSyncRunning) {
    return res.json({ success: true, alreadyRunning: true, data: allStoresSyncState });
  }
  allStoresSyncRunning = true;
  // Fire and forget - client polls status endpoint
  runAllStoresSync().catch((e) => {
    logger.error('all-stores sync crashed:', e);
    allStoresSyncState.status = 'error';
    allStoresSyncState.error = e.message;
    allStoresSyncState.finishedAt = new Date().toISOString();
    allStoresSyncRunning = false;
  });
  res.json({ success: true, started: true, data: allStoresSyncState });
}

async function getAllStoresSyncStatus(req, res) {
  res.json({ success: true, data: allStoresSyncState });
}

/**
 * Helper function to sync a single date
 */
async function syncSingleDate(connection, syncDate, storeId) {
  // Fetch invoice items
  const [invoiceItems] = await connection.execute(
    `SELECT
      DATE(i.invoice_date) as sale_date,
      ii.item_name,
      ii.qty
     FROM invoices i
     JOIN invoice_items ii ON i.id = ii.invoice_id
     WHERE DATE(i.invoice_date) = ? AND i.store_id = ?`,
    [syncDate, storeId]
  );

  // Fetch credit notes that could map to this date
  const [creditNotes] = await connection.execute(
    `SELECT id, items, return_date, date as cn_date
     FROM credit_notes
     WHERE store_id = ? AND (DATE(COALESCE(return_date, date)) >= ? OR DATE(date) = ?)`,
    [storeId, syncDate, syncDate]
  );

  const { byName: productsByName, byCode: productsByCode } = await getProductLookups(connection, storeId);
  const deductionsByDate = buildCreditNoteDeductions(creditNotes, productsByName, productsByCode);

  // Calculate net sales - aggregate invoice qty per item across all invoices first
  const invoiceQtyByItem = new Map();
  for (const invoiceItem of invoiceItems) {
    const itemName = invoiceItem.item_name;
    invoiceQtyByItem.set(itemName, (invoiceQtyByItem.get(itemName) || 0) + (Number(invoiceItem.qty) || 0));
  }

  const netSalesMap = new Map();
  for (const [itemName, invoiceQty] of invoiceQtyByItem) {
    const creditNoteQty = creditQtyForItem(itemName, syncDate, deductionsByDate, productsByName);
    const netQty = Math.max(0, invoiceQty - creditNoteQty);

    if (netQty > 0) {
      netSalesMap.set(itemName, netQty);
    }
  }

  // Insert to daily_sales with alias lookup
  let recordsInserted = 0;
  let skippedProducts = 0;
  let aliasMatches = 0;

  for (const [itemName, netQty] of netSalesMap) {
    let mlGroupId = null;

    // First check if item name has an alias (join with product_master to get ml_group_id)
    const [aliases] = await connection.execute(
      `SELECT pm.ml_group_id 
       FROM tomorrow_ai_product_aliases pa
       JOIN tomorrow_ai_product_master pm ON pa.product_id = pm.product_id
       WHERE pa.historical_item_code = ? OR pa.historical_name = ?`,
      [itemName, itemName]
    );

    if (aliases.length > 0) {
      mlGroupId = aliases[0].ml_group_id;
      aliasMatches++;
    } else {
      // Check if product exists in product_master
      const [existingProducts] = await connection.execute(
        `SELECT ml_group_id FROM tomorrow_ai_product_master WHERE name = ?`,
        [itemName]
      );

      if (existingProducts.length > 0) {
        mlGroupId = existingProducts[0].ml_group_id;
      }
    }

    // Skip if product doesn't exist in master, has no alias, or is pending ('0')
    if (!mlGroupId || mlGroupId === '0') {
      skippedProducts++;
      continue;
    }

    await connection.execute(
      `INSERT INTO tomorrow_ai_daily_sales
       (sale_date, ml_group_id, actual_sales, is_shop_open, store_id)
       VALUES (?, ?, ?, TRUE, ?)
       ON DUPLICATE KEY UPDATE
       actual_sales = VALUES(actual_sales),
       updated_at = CURRENT_TIMESTAMP`,
      [syncDate, mlGroupId, netQty, storeId]
    );
    recordsInserted++;
  }

  logger.debug(`Sync for ${syncDate}: ${recordsInserted} inserted, ${aliasMatches} matched via aliases, ${skippedProducts} skipped`);
  return { recordsInserted, skippedProducts, aliasMatches };
}

/**
 * Get daily sales data for inspection
 * This allows verification that data is being interpreted correctly
 */
async function getDailySalesData(req, res) {
  try {
    const { startDate, endDate, mlGroupId } = req.query;

    // Canonical product per group = latest created member (one name per group)
    let query = `
      SELECT
        ds.sale_date,
        ds.ml_group_id,
        pm.name as product_name,
        ds.actual_sales,
        ds.is_shop_open,
        e.event_name,
        DATEDIFF(e.event_date, ds.sale_date) as days_to_event
      FROM tomorrow_ai_daily_sales ds
      LEFT JOIN (
        SELECT ml_group_id, MAX(id) AS latest_id
        FROM tomorrow_ai_product_master
        WHERE ml_group_id IS NOT NULL AND ml_group_id != '0'
        GROUP BY ml_group_id
      ) latest ON latest.ml_group_id = ds.ml_group_id
      LEFT JOIN tomorrow_ai_product_master pm ON pm.id = latest.latest_id
      LEFT JOIN tomorrow_ai_events e ON ds.sale_date = e.event_date
      WHERE 1=1
    `;

    const params = [];

    if (startDate) {
      query += ` AND ds.sale_date >= ?`;
      params.push(startDate);
    }

    if (endDate) {
      query += ` AND ds.sale_date <= ?`;
      params.push(endDate);
    }

    if (mlGroupId) {
      query += ` AND ds.ml_group_id = ?`;
      params.push(mlGroupId);
    }

    query += ` ORDER BY ds.sale_date DESC, ds.ml_group_id ASC`;

    const [rows] = await db.execute(query, params);

    res.json({
      success: true,
      data: rows
    });

  } catch (error) {
    logger.error('Error fetching daily sales data:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * Get sync progress
 * Returns the latest sync log entry to show current progress
 */
async function getSyncProgress(req, res) {
  try {
    const [logs] = await db.execute(`
      SELECT
        sync_date,
        sync_type,
        records_processed,
        status,
        error_message,
        started_at,
        completed_at
      FROM tomorrow_ai_sync_log
      ORDER BY started_at DESC
      LIMIT 1
    `);

    if (logs.length === 0) {
      return res.json({
        success: true,
        data: null
      });
    }

    const latestLog = logs[0];
    const isRunning = latestLog.status === 'SUCCESS' && !latestLog.completed_at;

    res.json({
      success: true,
      data: {
        ...latestLog,
        is_running: isRunning
      }
    });

  } catch (error) {
    logger.error('Error fetching sync progress:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

module.exports = {
  syncSalesToTomorrowAI,
  syncStoreSalesForDate,
  bulkHistoricalSyncForStore,
  fullHistoricalSync,
  syncAllStoresHistorical,
  getAllStoresSyncStatus,
  getDailySalesData,
  getSyncProgress
};
