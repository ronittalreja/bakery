// File: backend/controllers/invoiceController.js
const { parsePdf } = require('../utils/parsePool');
const { downloadFileFromCloudinary } = require('../utils/cloudinary');
const Invoice = require('../models/Invoice');
const InvoiceItem = require('../models/InvoiceItem');
const Product = require('../models/Product');
const StockBatch = require('../models/StockBatch');
const fs = require('fs').promises;
const path = require('path');
const db = require('../config/database');
const logger = require('../utils/logger').createLogger('invoices');
const { istDateString, istToday, addDays: addDaysIST } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');
const salesCache = require('../utils/salesCache');

// Parse multiple invoices from a single PDF
const parseMultipleInvoices = async (req, res) => {
  try {
    logger.debug('Received parse request:', {
      query: req.query,
      body: req.body,
      file: !!req.file,
      user: req.user,
    });
    
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    // Ensure we have a proper buffer
    let buffer = req.file.buffer;
    if (!Buffer.isBuffer(buffer)) {
      buffer = Buffer.from(buffer);
    }
    
    logger.debug('Parse Multiple - Buffer type:', typeof buffer, 'Is Buffer:', Buffer.isBuffer(buffer), 'Length:', buffer.length);
    
    // Parse PDF (pdfjs position-aware extraction inside the parser, on a worker thread)
    const parsedData = await parsePdf({ kind: 'invoice', buffer, fileName: req.file?.originalname || 'invoice.pdf' });
    logger.debug('Parse Multiple - parsed invoices:', parsedData.totalInvoices);

    if (!parsedData.success) {
      return res.status(400).json({ 
        success: false, 
        error: parsedData.error || 'Failed to parse invoices' 
      });
    }

    return res.json(parsedData);
  } catch (error) {
    logger.error('Multiple invoice parsing error:', error);
    res.status(500).json({ 
      success: false, 
      error: `Failed to parse invoices: ${error.message}` 
    });
  }
};

const roundUpToNearest5 = (value) => {
  const remainder = value % 5;
  return remainder === 0 ? value : value + (5 - remainder);
};

const computeMrp = (invoicePrice) => roundUpToNearest5(Math.ceil(invoicePrice * 1.33)); // +33%, round up to nearest 5

const computeGrmLossValue = (invoicePrice) => Number((invoicePrice * 0.15).toFixed(2));

// Bulk uploads set BULK_QUIET=1 to silence per-item logging
const BULK_QUIET = !!process.env.BULK_QUIET;
const dlog = BULK_QUIET ? () => {} : (...args) => logger.debug(...args);

// Insert one parsed invoice + items + product/stock updates inside a transaction
// existingInvoiceId: when an invoice row already exists as a header-only stub
// (created by ROS receipt processing before the real invoice PDF arrived),
// reuse it and fill in items/stock instead of skipping or duplicating.
// Pull email-source fields off the multipart body (set by storeSetupWorker /
// storeEmailSync when the PDF came from a store mailbox via IMAP).
const sourceMetaFromBody = (body = {}) => ({
  source: body.source || null,
  imapUid: body.imap_uid || null,
  imapMessageId: body.imap_message_id || null,
  imapFilename: body.imap_filename || null,
});

const insertInvoiceRecord = async (parsedData, storeId, fileName, existingInvoiceId = null, sourceMeta = null) => {
  // Retry on InnoDB/TiDB deadlocks and lock-wait timeouts — concurrent bulk
  // workers contend on the same product/stock rows.
  let healId = null; // set when a commit-time dup reveals an item-less stub
  for (let attempt = 1; attempt <= 4; attempt++) {
    const connection = await db.getConnection();
    try {
    await connection.beginTransaction();

    // Create invoice (or reuse existing stub row)
    let invoiceId = existingInvoiceId || healId;
    if (!invoiceId) {
      invoiceId = await Invoice.create(
        {
          invoiceNo: parsedData.invoiceNo,
          invoiceDate: parsedData.invoiceDate,
          store: parsedData.store,
          totalAmount: parsedData.totalAmount,
          fileReference: fileName,
          store_id: storeId,
          source: sourceMeta?.source || null,
          imapUid: sourceMeta?.imapUid || null,
          imapMessageId: sourceMeta?.imapMessageId || null,
          imapFilename: sourceMeta?.imapFilename || null
        },
        connection
      );
    } else {
      // The stub existed at check-time — verify it's still there inside the
      // txn (locking read) before writing items, else invoice_items hits the FK.
      const [stillThere] = await connection.execute('SELECT id FROM invoices WHERE id = ? FOR UPDATE', [invoiceId]);
      if (!stillThere.length) {
        throw new Error(`Invoice stub ${invoiceId} no longer exists`);
      }
      await connection.execute(
        `UPDATE invoices SET file_reference = ?, total_amount = ?, invoice_date = ?, store = ?, status = COALESCE(status, ?),
           source = COALESCE(source, ?), imap_uid = COALESCE(imap_uid, ?),
           imap_message_id = COALESCE(imap_message_id, ?), imap_filename = COALESCE(imap_filename, ?)
         WHERE id = ?`,
        [fileName, parsedData.totalAmount, parsedData.invoiceDate, parsedData.store, 'uploaded',
         sourceMeta?.source || null, sourceMeta?.imapUid || null,
         sourceMeta?.imapMessageId || null, sourceMeta?.imapFilename || null, invoiceId]
      );
    }

    // Determine if this is a historical invoice (more than 30 days old or before 2024)
    const invoiceDate = new Date(parsedData.invoiceDate);
    const today = new Date(`${istToday()}T00:00:00Z`);
    const thirtyDaysAgo = new Date(today);
    thirtyDaysAgo.setUTCDate(today.getUTCDate() - 30);
    const isHistorical = invoiceDate < thirtyDaysAgo || (istDateString(invoiceDate) || '').slice(0, 4) < '2024';

    dlog(`Invoice ${parsedData.invoiceNo} date: ${parsedData.invoiceDate}, isHistorical: ${isHistorical}`);

    // Process items — sorted by item_code so concurrent uploads acquire
    // product-row locks in the same order (prevents TiDB deadlocks).
    const sortedItems = [...parsedData.items].sort((a, b) =>
      String(a.itemCode).localeCompare(String(b.itemCode))
    );
    // Rows collected during the per-item loop and inserted as two multi-row
    // statements after it — same rows, same order, far fewer round-trips.
    const invoiceItemRows = [];
    const stockBatchRows = [];

    for (const item of sortedItems) {
      dlog(`Processing item: ${item.itemCode} - ${item.itemName}, rate: ${item.rate}`);

      let [product] = await connection.execute('SELECT id, invoice_price, sale_price, gst_rate, name, shelf_life_days FROM products WHERE item_code = ?', [item.itemCode]);
      let productId;
      // Effective shelf_life_days AFTER this item's product write — used for
      // batch expiry. Mirrors the old post-update re-query without a round-trip.
      let itemShelfLifeDays = null;
      
      if (product && product.length > 0) {
        productId = product[0].id;
        const currentInvoicePrice = product[0].invoice_price;
        const currentSalePrice = product[0].sale_price;
        const currentName = product[0].name;
        
        dlog(`Product found: ID ${productId}, current invoice_price: ${currentInvoicePrice}, new invoice_price: ${item.rate}`);
        
        // GST rate: record every change in product_gst_history effective from
        // this invoice's date — old rate = rate in effect BEFORE this invoice
        // (from history, not the current product rate, so backdated uploads
        // stay correct). products.gst_rate always reflects the NEWEST-dated
        // invoice's rate; older uploads never overwrite it.
        if (item.gstRate !== null && item.gstRate !== undefined) {
          const gstEffectiveDate = istDateString(parsedData.invoiceDate) || istToday();
          const newRate = Number(item.gstRate);
          try {
            const [prevRows] = await connection.execute(
              `SELECT new_gst_rate FROM product_gst_history
               WHERE store_id = ? AND item_code = ? AND effective_date < ?
               ORDER BY effective_date DESC, id DESC LIMIT 1`,
              [storeId, item.itemCode, gstEffectiveDate]
            );
            const oldRate = prevRows.length
              ? (prevRows[0].new_gst_rate === null ? null : Number(prevRows[0].new_gst_rate))
              : (product[0].gst_rate === null || product[0].gst_rate === undefined ? null : Number(product[0].gst_rate));
            if (oldRate !== newRate) {
              await connection.execute(
                `INSERT INTO product_gst_history
                 (store_id, product_id, item_code, item_name, old_gst_rate, new_gst_rate, effective_date, invoice_id, invoice_number)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [storeId, productId, item.itemCode, item.itemName,
                 oldRate, newRate, gstEffectiveDate, invoiceId, parsedData.invoiceNo]
              );
            }
            const [maxRows] = await connection.execute(
              `SELECT DATE_FORMAT(MAX(effective_date), '%Y-%m-%d') md
               FROM product_gst_history WHERE store_id = ? AND item_code = ?`,
              [storeId, item.itemCode]
            );
            const newestDate = maxRows[0]?.md || null;
            if (newestDate && gstEffectiveDate >= newestDate &&
                (product[0].gst_rate === null || Number(product[0].gst_rate) !== newRate)) {
              await connection.execute('UPDATE products SET gst_rate = ?, updated_at = NOW() WHERE id = ?', [newRate, productId]);
            }
          } catch (e) { logger.warn('product_gst_history update failed:', e.message); }
        }

        // For historical invoices, don't update product prices - preserve current prices
        if (!isHistorical) {
          // Update pricing and also ensure category/shelf-life present using item code inference
          const inferred = await Product.inferCategoryAndShelfLifeAsync(item.itemCode);
          const newMrp = computeMrp(item.rate);
          const newGrmValue = computeGrmLossValue(item.rate);
          
          try {
            await connection.execute(
              'UPDATE products SET name = ?, invoice_price = ?, sale_price = ?, grm_value = ?, category = COALESCE(category, ?), shelf_life_days = COALESCE(shelf_life_days, ?), updated_at = NOW() WHERE id = ?',
              [item.itemName, item.rate, newMrp, newGrmValue, inferred.category || null, inferred.shelf_life_days ?? null, productId]
            );
            // Post-update shelf life = existing ?? inferred (COALESCE semantics)
            itemShelfLifeDays = product[0].shelf_life_days ?? inferred.shelf_life_days ?? null;
            dlog(`✓ Updated product ${item.itemCode}: invoice_price ${currentInvoicePrice} -> ${item.rate}, sale_price ${currentSalePrice} -> ${newMrp}`);

            // Track price changes: flag the invoice/item so UI can highlight it
            const invoicePriceChanged = Number(currentInvoicePrice) !== Number(item.rate);
            const salePriceChanged = Number(currentSalePrice) !== Number(newMrp);
            if (invoicePriceChanged || salePriceChanged) {
              await connection.execute(
                `INSERT INTO product_price_changes
                 (store_id, product_id, item_code, item_name, old_invoice_price, new_invoice_price, old_sale_price, new_sale_price, invoice_id, invoice_number, effective_date)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [storeId, productId, item.itemCode, item.itemName,
                 currentInvoicePrice, item.rate, currentSalePrice, newMrp,
                 invoiceId, parsedData.invoiceNo, istDateString(parsedData.invoiceDate)]
              );
              dlog(`⚑ Price change recorded for ${item.itemCode}: ${currentInvoicePrice} -> ${item.rate}`);
            }
          } catch (updateError) {
            logger.error(`✗ Failed to update product ${item.itemCode}:`, updateError);
            throw updateError;
          }
        } else {
          dlog(`⏭ Historical invoice - skipping product price update for ${item.itemCode}, preserving current prices`);
          itemShelfLifeDays = product[0].shelf_life_days ?? null;
        }
      } else {
        dlog(`Product not found for item_code ${item.itemCode}, creating new product`);
        const inferred = await Product.inferCategoryAndShelfLifeAsync(item.itemCode);
        itemShelfLifeDays = inferred.shelf_life_days ?? null;
        const newMrp = computeMrp(item.rate);
        const newGrmValue = computeGrmLossValue(item.rate);
        
        try {
          const mongenieId = await require('../utils/productUid').nextMongenieId(connection);
          const [result] = await connection.execute(
            'INSERT INTO products (name, item_code, mongenie_id, hsn_code, invoice_price, sale_price, grm_value, gst_rate, category, shelf_life_days, store_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [item.itemName, item.itemCode, mongenieId, item.hsnCode, item.rate, newMrp, newGrmValue, item.gstRate ?? null, inferred.category || null, inferred.shelf_life_days ?? null, storeId]
          );
          productId = result.insertId;
          // Mirror into Tomorrow AI product master as pending (group '0')
          require('../utils/tomorrowAIProductSync')
            .ensureProductInMaster({ productId, name: item.itemName, category: inferred.category, price: newMrp })
            .catch(() => {});
          if (item.gstRate !== null && item.gstRate !== undefined) {
            try {
              await connection.execute(
                `INSERT INTO product_gst_history
                 (store_id, product_id, item_code, item_name, old_gst_rate, new_gst_rate, effective_date, invoice_id, invoice_number)
                 VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
                [storeId, productId, item.itemCode, item.itemName,
                 Number(item.gstRate), istDateString(parsedData.invoiceDate) || istToday(), invoiceId, parsedData.invoiceNo]
              );
            } catch (e) { logger.warn('product_gst_history insert failed:', e.message); }
          }
          dlog(`✓ Created new product ${item.itemCode} with ID ${productId}, invoice_price: ${item.rate}, sale_price: ${newMrp}`);
        } catch (insertError) {
          // Concurrent uploads can race on the same new item_code — the other
          // transaction won the insert. Reuse that row instead of failing.
          // FOR UPDATE is a locking (current) read — a plain SELECT inside this
          // transaction uses the REPEATABLE-READ snapshot and can't see rows the
          // winner committed after we began.
          if (insertError.code === 'ER_DUP_ENTRY') {
            const [again] = await connection.execute('SELECT id FROM products WHERE item_code = ? FOR UPDATE', [item.itemCode]);
            if (again.length) {
              productId = again[0].id;
              dlog(`↺ Product ${item.itemCode} created by concurrent upload — reusing ID ${productId}`);
            } else {
              throw insertError;
            }
          } else {
            logger.error(`✗ Failed to create product ${item.itemCode}:`, insertError);
            throw insertError;
          }
        }
      }

      invoiceItemRows.push({
        invoiceId,
        store_id: storeId,
        slNo: item.slNo,
        itemCode: item.itemCode,
        itemName: item.itemName,
        hsnCode: item.hsnCode,
        qty: item.qty,
        uom: item.uom,
        rate: item.rate,
        total: item.total,
        taxableValue: item.taxableValue,
        gstRate: item.gstRate,
        gstAmount: item.gstAmount,
      });

      // Compute expiry using product shelf_life_days (0 means no expiry)
      const shelfLifeDays = Number(itemShelfLifeDays ?? 0);
      const invDateStr = istDateString(parsedData.invoiceDate);
      let expiryDateStr = '2099-12-31';
      if (shelfLifeDays && invDateStr) {
        expiryDateStr = addDaysIST(invDateStr, shelfLifeDays);
      }

      // Always store the invoice prices in stock batches (historical or current)
      // This ensures historical data is preserved for accurate calculations
      const batchInvoicePrice = item.rate;
      const batchSalePrice = computeMrp(item.rate);
      
      dlog(`Creating stock batch with prices: invoice=${batchInvoicePrice}, sale=${batchSalePrice} (historical: ${isHistorical})`);

      stockBatchRows.push({
        productId,
        quantity: item.qty,
        expiryDate: expiryDateStr,
        invoiceDate: parsedData.invoiceDate,
        invoiceReference: parsedData.invoiceNo,
        invoicePrice: batchInvoicePrice,
        salePrice: batchSalePrice,
        storeId: storeId
      });
    }

    // Bulk-insert collected rows — identical data/order, one round-trip each
    // (chunked inside bulkCreate for very large invoices).
    await InvoiceItem.bulkCreate(invoiceItemRows, connection);
    await StockBatch.bulkCreate(stockBatchRows, connection);

    await connection.commit();

    // Invalidate the memoized sales computation for this invoice's date
    salesCache.invalidateDate(storeId, istDateString(parsedData.invoiceDate));

    // Check if this invoice appears in any existing ROS receipts and update status.
    // Skipped during bulk uploads (BULK_QUIET) - reconcileClearedStatuses covers it.
    if (!BULK_QUIET) {
      await checkAndUpdateInvoiceStatus(invoiceId, parsedData.invoiceNo, connection, storeId);
    }

    return invoiceId;
    } catch (error) {
      await connection.rollback().catch(() => {});
      const errMsg = String(error.sqlMessage || error.message || '');
      const isDeadlock = error.code === 'ER_LOCK_DEADLOCK' || /deadlock/i.test(errMsg);
      const isLockWait = error.code === 'ER_LOCK_WAIT_TIMEOUT' || /lock wait timeout/i.test(errMsg);
      if ((isDeadlock || isLockWait) && attempt < 4) {
        await new Promise(r => setTimeout(r, 300 * attempt + Math.random() * 500));
        continue;
      }
      if (error.code === 'ER_DUP_ENTRY') {
        // TiDB runs optimistic transactions — duplicate keys surface at COMMIT,
        // outside the per-item catches. Two cases:
        //  a) uq_invoices_store_number — the invoice already exists. If it has
        //     items it's a true duplicate → report as skipped; if it's an
        //     item-less stub (ROS-created) retry once as a heal.
        //  b) products.item_code / other — a concurrent txn won the insert and
        //     has committed; retrying re-reads it via the SELECT/FOR UPDATE paths.
        if (/uq_invoices_store_number|`?invoices`?\./i.test(errMsg)) {
          const [ex] = await db.execute(
            'SELECT id FROM invoices WHERE invoice_number = ? AND store_id = ?',
            [parsedData.invoiceNo, storeId]
          );
          if (ex.length) {
            const [[{ c }]] = await db.execute(
              'SELECT COUNT(*) AS c FROM invoice_items WHERE invoice_id = ?',
              [ex[0].id]
            );
            if (Number(c) > 0) return { duplicate: true, invoiceId: ex[0].id };
            healId = ex[0].id;
            if (attempt < 4) {
              await new Promise(r => setTimeout(r, 300 * attempt + Math.random() * 500));
              continue;
            }
          }
        }
        if (attempt < 4) {
          await new Promise(r => setTimeout(r, 300 * attempt + Math.random() * 500));
          continue;
        }
      }
      throw error;
    } finally {
      connection.release();
    }
  }
};

const uploadInvoice = async (req, res) => {
  try {
    logger.debug('Received upload request:', {
      query: req.query,
      body: req.body,
      file: !!req.file,
      user: req.user,
    });
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    const isPreview = req.query.preview === 'true';
    
    logger.debug('File info:', {
      fieldname: req.file.fieldname,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      path: req.file.path,
      public_id: req.file.public_id,
      buffer: !!req.file.buffer,
      allKeys: Object.keys(req.file)
    });
    
    // With Cloudinary, we get req.file.path (Cloudinary URL) instead of buffer
    let buffer;
    if (req.file.buffer) {
      // If we have a buffer (memory storage), use it directly
      buffer = req.file.buffer;
      if (!Buffer.isBuffer(buffer)) {
        buffer = Buffer.from(buffer);
      }
      logger.debug('✅ Using file buffer directly, length:', buffer.length);
    } else if (req.file.path) {
      // If we have a Cloudinary path, download the file
      logger.debug('Downloading file from Cloudinary:', req.file.path);
      logger.debug('Public ID:', req.file.public_id);
      
      // Use the same improved approach as checkInvoice
      let publicId = req.file.public_id || req.file.filename;
      
      // If still no public_id, try to extract from path
      if (!publicId && req.file.path) {
        // Extract public_id from Cloudinary URL patterns
        const patterns = [
          /\/v\d+\/(.+?)\.pdf$/,  // Standard: /v1234567890/folder/file.pdf
          /\/monginis\/invoices\/(.+?)\.pdf$/,  // Custom folder
          /https:\/\/res\.cloudinary\.com\/[^\/]+\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Full URL
          /\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Alternative path
          /\/upload\/v\d+\/(.+?)\.pdf$/  // Another alternative
        ];
        
        for (const pattern of patterns) {
          const match = req.file.path.match(pattern);
          if (match) {
            publicId = match[1];
            logger.debug('✅ Extracted public_id using pattern:', pattern.toString(), '->', publicId);
            break;
          }
        }
      }
      
      // Last resort: use original filename without extension
      if (!publicId && req.file.originalname) {
        publicId = req.file.originalname.replace(/\.[^/.]+$/, "");
        logger.debug('Using original filename as public_id:', publicId);
      }
      
      logger.debug('Using public_id:', publicId);
      
      if (!publicId) {
        return res.status(400).json({ 
          success: false, 
          error: 'Could not determine Cloudinary public_id for file download' 
        });
      }
      
      buffer = await downloadFileFromCloudinary(publicId);
    } else {
      return res.status(400).json({ 
        success: false, 
        error: 'No file buffer or Cloudinary path found' 
      });
    }
    
    logger.debug('Upload - Buffer type:', typeof buffer, 'Is Buffer:', Buffer.isBuffer(buffer), 'Length:', buffer.length);
    
    // Try to parse multiple invoices first
    const multipleInvoicesData = await parsePdf({ kind: 'invoice', buffer, fileName: req.file?.originalname || 'invoice.pdf' });
    
    let parsedData;
    
    // If multiple invoices found, use the first one for backward compatibility
    if (multipleInvoicesData.success && multipleInvoicesData.invoices.length > 0) {
      logger.debug(`Found ${multipleInvoicesData.invoices.length} invoices, using first one for upload`);
      parsedData = multipleInvoicesData.invoices[0];
    } else {
      // Fallback: try to parse as single invoice using the new parser
      logger.debug('No multiple invoices found, trying single invoice parsing');
      if (multipleInvoicesData.success && multipleInvoicesData.invoices.length === 0) {
        return res.status(400).json({ success: false, error: 'No valid invoices found in the PDF' });
      } else {
        return res.status(400).json({ success: false, error: 'Failed to parse PDF: ' + (multipleInvoicesData.error || 'Unknown error') });
      }
    }
    
    logger.debug('Parsed invoice data:', parsedData);

    // Validate parsed data
    if (
      !parsedData ||
      typeof parsedData.invoiceNo !== 'string' ||
      !parsedData.invoiceNo.trim() ||
      !parsedData.invoiceDate ||
      isNaN(new Date(parsedData.invoiceDate).getTime()) ||
      typeof parsedData.store !== 'string' ||
      !parsedData.store.trim() ||
      typeof parsedData.totalAmount !== 'number' ||
      !Array.isArray(parsedData.items) ||
      parsedData.items.length === 0
    ) {
      return res.status(400).json({ success: false, error: 'Invalid invoice data: missing or incorrect required fields' });
    }

    // Validate each item
    for (const item of parsedData.items) {
      if (
        typeof item.slNo !== 'number' ||
        typeof item.itemCode !== 'string' ||
        !item.itemCode.trim() ||
        typeof item.itemName !== 'string' ||
        !item.itemName.trim() ||
        typeof item.hsnCode !== 'string' ||
        !item.hsnCode.trim() ||
        typeof item.qty !== 'number' ||
        item.qty <= 0 ||
        typeof item.uom !== 'string' ||
        !item.uom.trim() ||
        typeof item.rate !== 'number' ||
        item.rate <= 0 ||
        typeof item.total !== 'number' ||
        item.total <= 0
      ) {
        return res.status(400).json({ success: false, error: `Invalid item data: ${JSON.stringify(item)}` });
      }
    }

    // Validate invoice
    const invoiceDate = new Date(parsedData.invoiceDate);
    if (isNaN(invoiceDate.getTime())) {
      return res.status(400).json({ success: false, error: 'Invalid invoice date' });
    }
    const isToday = istDateString(invoiceDate) === istDateString(req.body.invoiceDate || new Date());
    const isCorrectStore = parsedData.store === 'YOUR_STORE_NAME'; // Replace with actual store name
    const isValid = isToday && isCorrectStore;

    const validationResult = {
      ...parsedData,
      totalQty: parsedData.items.reduce((sum, item) => sum + item.qty, 0),
      validation: {
        isToday,
        isCorrectStore,
        isValid,
      },
    };

    if (isPreview) {
      return res.json({ success: true, message: 'Invoice preview successful', data: validationResult });
    }



    // Admins may upload on behalf of another store via form field store_id
    const storeId = resolveStoreId(req, req.body?.store_id) || req.store_id || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store context required' });
    }

    // Save the PDF once - all invoices inside it share this file reference
    const fileName = `${parsedData.invoiceNo}_${Date.now()}.pdf`;
    const filePath = path.join(__dirname, '../Uploads', fileName);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);

    const allInvoices = multipleInvoicesData.invoices;
    const successfulUploads = [];
    const skippedUploads = [];
    const failedUploads = [];
    const healedUploads = [];

    for (const inv of allInvoices) {
      try {
        // Per-invoice validation
        if (
          !inv ||
          typeof inv.invoiceNo !== 'string' || !inv.invoiceNo.trim() ||
          !inv.invoiceDate || isNaN(new Date(inv.invoiceDate).getTime()) ||
          typeof inv.store !== 'string' || !inv.store.trim() ||
          typeof inv.totalAmount !== 'number' ||
          !Array.isArray(inv.items) || inv.items.length === 0
        ) {
          throw new Error('Invalid invoice data: missing or incorrect required fields');
        }
        for (const item of inv.items) {
          if (
            typeof item.slNo !== 'number' ||
            typeof item.itemCode !== 'string' || !item.itemCode.trim() ||
            typeof item.itemName !== 'string' || !item.itemName.trim() ||
            typeof item.hsnCode !== 'string' || !item.hsnCode.trim() ||
            typeof item.qty !== 'number' || item.qty <= 0 ||
            typeof item.uom !== 'string' || !item.uom.trim() ||
            typeof item.rate !== 'number' || item.rate <= 0 ||
            typeof item.total !== 'number' || item.total <= 0
          ) {
            throw new Error(`Invalid item data: ${JSON.stringify(item)}`);
          }
        }

        // Skip invoices already uploaded for this store (partial uploads allowed)
        const [existing] = await db.execute(
          'SELECT id FROM invoices WHERE invoice_number = ? AND store_id = ?',
          [inv.invoiceNo, storeId]
        );
        if (existing.length > 0) {
          // Header-only stubs are auto-created by ROS receipt processing before
          // the real invoice PDF arrives — fill in items instead of skipping.
          const [[{ itemCount }]] = await db.execute(
            'SELECT COUNT(*) AS itemCount FROM invoice_items WHERE invoice_id = ?',
            [existing[0].id]
          );
          if (itemCount > 0) {
            skippedUploads.push({ invoiceNo: inv.invoiceNo });
            continue;
          }
          try {
            await insertInvoiceRecord(inv, storeId, fileName, existing[0].id, sourceMetaFromBody(req.body));
            healedUploads.push({ invoiceNo: inv.invoiceNo });
          } catch (healError) {
            logger.error(`Failed to heal stub invoice ${inv.invoiceNo}:`, healError);
            failedUploads.push({ invoiceNo: inv.invoiceNo, error: healError.message });
          }
          continue;
        }

        const insResult = await insertInvoiceRecord(inv, storeId, fileName, null, sourceMetaFromBody(req.body));
        if (insResult && insResult.duplicate) {
          // Lost a commit-time race — invoice was inserted by a concurrent upload
          skippedUploads.push({ invoiceNo: inv.invoiceNo });
        } else {
          successfulUploads.push({
            invoiceNo: inv.invoiceNo,
            itemsCount: inv.items.length,
            totalAmount: inv.totalAmount,
          });
        }
      } catch (invError) {
        logger.error(`Error processing invoice ${inv?.invoiceNo || 'unknown'}:`, invError);
        failedUploads.push({ invoiceNo: inv?.invoiceNo || 'Unknown', error: invError.message });
      }
    }

    if (successfulUploads.length === 0 && healedUploads.length === 0) {
      const detail = failedUploads.length > 0
        ? failedUploads.map(f => `${f.invoiceNo}: ${f.error}`).join('; ')
        : `Already uploaded: ${skippedUploads.map(s => s.invoiceNo).join(', ')}`;
      return res.status(400).json({
        success: false,
        error: `No new invoices uploaded. ${detail}`,
        skippedUploads,
        failedUploads,
      });
    }

    const message =
      `${successfulUploads.length} invoice(s) uploaded successfully` +
      (healedUploads.length > 0 ? `, ${healedUploads.length} existing invoice(s) filled with items` : '') +
      (skippedUploads.length > 0 ? `, ${skippedUploads.length} skipped (already exists)` : '') +
      (failedUploads.length > 0 ? `, ${failedUploads.length} failed` : '');

    res.json({
      success: true,
      message,
      data: validationResult,
      totalInvoices: allInvoices.length,
      successfulUploads,
      healedUploads,
      skippedUploads,
      failedUploads,
    });
  } catch (error) {
    logger.error('Invoice processing error:', error);
    res.status(500).json({ success: false, error: `Failed to process invoice: ${error.message}` });
  }
};

const verifyInvoice = async (req, res) => {
  try {
    const { invoiceDate, verified } = req.body;
    if (!invoiceDate || verified === undefined) {
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    }
    res.json({ success: true, message: 'Invoice verified successfully' });
  } catch (error) {
    logger.error('Invoice verification error:', error);
    res.status(500).json({ success: false, error: `Failed to verify invoice: ${error.message}` });
  }
};

// Check if invoice exists in any ROS receipt and update status to cleared (reverse logic)
const checkAndUpdateInvoiceStatus = async (invoiceId, invoiceNumber, connection, storeId = null) => {
  try {
    logger.debug(`Checking reverse logic for invoice: ${invoiceNumber}`);
    
    // Check if this invoice number exists in any ROS receipt bills (same store only)
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    const [rosReceipts] = await connection.execute(`
      SELECT id, receipt_number, bills 
      FROM ros_receipts 
      WHERE JSON_SEARCH(bills, 'one', ?, NULL, '$[*].bill_number') IS NOT NULL${storeFilter}
    `, [invoiceNumber, ...storeParams]);
    
    if (rosReceipts.length > 0) {
      logger.debug(`Found ${rosReceipts.length} ROS receipt(s) containing invoice ${invoiceNumber}`);
      
      // Update invoice status to cleared
      await connection.execute(`
        UPDATE invoices 
        SET status = 'cleared' 
        WHERE id = ?
      `, [invoiceId]);
      
      logger.debug(`Updated invoice ${invoiceNumber} status to 'cleared' due to existing ROS receipt`);
      
      // Record the clearing in ros_receipt_cleared_items for each matching ROS receipt
      for (const rosReceipt of rosReceipts) {
        const bills = typeof rosReceipt.bills === 'string' ? JSON.parse(rosReceipt.bills) : rosReceipt.bills;
        
        // Find the matching bill in this ROS receipt
        const matchingBill = bills.find(bill => bill.bill_number === invoiceNumber && bill.doc_type === 'SR');
        
        if (matchingBill) {
          await connection.execute(`
            INSERT INTO ros_receipt_cleared_items 
            (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) 
            VALUES (?, 'invoice', ?, ?, ?, ?)
          `, [rosReceipt.id, invoiceId, invoiceNumber, matchingBill.amount, storeId]);
          
          logger.debug(`Recorded clearing for invoice ${invoiceNumber} in ROS receipt ${rosReceipt.receipt_number}`);
        }
      }
    } else {
      logger.debug(`No ROS receipt found containing invoice ${invoiceNumber}`);
    }
  } catch (error) {
    logger.error('Error checking reverse logic for invoice:', error);
    // Don't throw error - this is a nice-to-have feature
  }
};

const checkInvoice = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }
    
    logger.debug('File info:', {
      fieldname: req.file.fieldname,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      path: req.file.path,
      public_id: req.file.public_id,
      buffer: !!req.file.buffer,
      allKeys: Object.keys(req.file)
    });
    
    // With Cloudinary, we get req.file.path (Cloudinary URL) instead of buffer
    let buffer;
    if (req.file.buffer) {
      // If we have a buffer (memory storage), use it directly
      buffer = req.file.buffer;
      if (!Buffer.isBuffer(buffer)) {
        buffer = Buffer.from(buffer);
      }
      logger.debug('✅ Using file buffer directly, length:', buffer.length);
    } else if (req.file.path) {
      // If we have a Cloudinary path, download the file
      logger.debug('Downloading file from Cloudinary:', req.file.path);
      logger.debug('Public ID:', req.file.public_id);
      
      // Use the same approach as ROS receipt controller with better fallbacks
      let publicId = req.file.public_id || req.file.filename;
      
      // If still no public_id, try to extract from path
      if (!publicId && req.file.path) {
        // Extract public_id from Cloudinary URL patterns
        const patterns = [
          /\/v\d+\/(.+?)\.pdf$/,  // Standard: /v1234567890/folder/file.pdf
          /\/monginis\/invoices\/(.+?)\.pdf$/,  // Custom folder
          /https:\/\/res\.cloudinary\.com\/[^\/]+\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Full URL
          /\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Alternative path
          /\/upload\/v\d+\/(.+?)\.pdf$/  // Another alternative
        ];
        
        for (const pattern of patterns) {
          const match = req.file.path.match(pattern);
          if (match) {
            publicId = match[1];
            logger.debug('✅ Extracted public_id using pattern:', pattern.toString(), '->', publicId);
            break;
          }
        }
      }
      
      // Last resort: use original filename without extension
      if (!publicId && req.file.originalname) {
        publicId = req.file.originalname.replace(/\.[^/.]+$/, "");
        logger.debug('Using original filename as public_id:', publicId);
      }
      
      logger.debug('Using public_id:', publicId);
      
      if (!publicId) {
        logger.error('No public_id found. File object:', {
          path: req.file.path,
          public_id: req.file.public_id,
          originalname: req.file.originalname,
          fieldname: req.file.fieldname
        });
        return res.status(400).json({ 
          success: false, 
          error: 'Could not determine Cloudinary public_id for file download' 
        });
      }
      
      try {
        buffer = await downloadFileFromCloudinary(publicId);
      } catch (downloadError) {
        logger.error('Error downloading file from Cloudinary:', downloadError);
        return res.status(400).json({ 
          success: false, 
          error: `Failed to download file from Cloudinary: ${downloadError.message}` 
        });
      }
    } else {
      return res.status(400).json({ 
        success: false, 
        error: 'No file buffer or Cloudinary path found' 
      });
    }
    
    logger.debug('Buffer type:', typeof buffer, 'Is Buffer:', Buffer.isBuffer(buffer), 'Length:', buffer.length);
    
    // Use the new InvoiceParser (on a worker thread)
    try {
      const parsedData = await parsePdf({ kind: 'invoice', buffer, fileName: req.file?.originalname || 'invoice.pdf' });
      
      if (!parsedData.success) {
        return res.status(400).json({ 
          success: false, 
          error: parsedData.error || 'Failed to parse invoice' 
        });
      }
      
      // Return all invoices for preview with proper structure
      if (parsedData.invoices && parsedData.invoices.length > 0) {
        if (parsedData.invoices.length === 1) {
          // Single invoice - return the first one for backward compatibility
          res.json({ success: true, data: parsedData.invoices[0] });
        } else {
          // Multiple invoices - return structured data for frontend
          res.json({ 
            success: true, 
            data: parsedData.invoices[0], // First invoice for backward compatibility
            invoiceCount: parsedData.invoices.length,
            allInvoices: parsedData.invoices
          });
        }
      } else {
        res.json({ success: true, data: null });
      }
    } catch (pdfError) {
      logger.error('PDF parsing error:', pdfError);
      return res.status(400).json({ 
        success: false, 
        error: `Failed to parse PDF: ${pdfError.message}` 
      });
    }
  } catch (error) {
    logger.error('Invoice check error:', error);
    res.status(400).json({ success: false, error: `Failed to validate invoice: ${error.message}` });
  }
};

const getInvoicesByMonth = async (req, res) => {
  try {
    const { month, year } = req.query;
    
    // Handle "all" case for full year data
    if (month === 'all' || (month && month.includes('-all'))) {
      let yearToUse;
      if (month.includes('-all')) {
        yearToUse = month.split('-')[0];
      } else {
        yearToUse = year;
      }
      
      if (!yearToUse || !/^\d{4}$/.test(yearToUse)) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid year format' 
        });
      }
      
      // Return demo data if demo user
      
      
      const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
      if (!storeId) {
        return res.status(400).json({ success: false, error: 'User store_id not found' });
      }

      const [invoices] = await db.execute(
        `SELECT i.*,
           EXISTS(SELECT 1 FROM product_price_changes pc WHERE pc.invoice_id = i.id) AS has_price_change
         FROM invoices i
         WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
         ORDER BY i.invoice_date DESC`,
        [parseInt(yearToUse), storeId]
      );
      
      res.json({ 
        success: true, 
        invoices 
      });
      return;
    }
    
    // Return demo data if demo user
    
    
    if (!month || !year) {
      return res.status(400).json({
        success: false,
        error: 'Month and year are required'
      });
    }

    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    const [invoices] = await db.execute(
      `SELECT i.*,
         EXISTS(SELECT 1 FROM product_price_changes pc WHERE pc.invoice_id = i.id) AS has_price_change
       FROM invoices i
       WHERE MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
       ORDER BY i.invoice_date DESC`,
      [parseInt(month), parseInt(year), storeId]
    );
    
    res.json({ 
      success: true, 
      invoices,
      count: invoices.length 
    });
  } catch (error) {
    logger.error('Error fetching invoices by month:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get invoice by ID (for payments page)
const getInvoiceById = async (req, res) => {
  try {
    const { id } = req.params;
    
    // Return demo data if demo user
    
    
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const [rows] = await db.execute(`SELECT * FROM invoices WHERE id = ?${storeFilter}`, [parseInt(id), ...(storeId ? [storeId] : [])]);
    const invoice = rows[0];

    if (!invoice) {
      return res.status(404).json({ 
        success: false, 
        error: 'Invoice not found' 
      });
    }

    const [priceChanges] = await db.execute(
      'SELECT * FROM product_price_changes WHERE invoice_id = ? ORDER BY id',
      [invoice.id]
    );
    invoice.has_price_change = priceChanges.length > 0;
    invoice.price_changes = priceChanges;

    res.json({ 
      success: true, 
      invoice 
    });
  } catch (error) {
    logger.error('Error fetching invoice:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
};

// Get invoice items (for payments page)
const getInvoiceItems = async (req, res) => {
  try {
    const { id } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND i.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    
    // Return demo data if demo user
    
    
    // Get invoice items from the invoice_items table
    const [items] = await db.execute(`
      SELECT 
        ii.id,
        ii.item_name as product_name,
        ii.qty as quantity,
        ii.rate as unit_price,
        ii.total as total_price,
        ii.item_code,
        ii.hsn_code,
        ii.uom,
        EXISTS(
          SELECT 1 FROM product_price_changes pc
          WHERE pc.invoice_id = ii.invoice_id AND pc.item_code = ii.item_code
        ) AS price_changed
      FROM invoice_items ii
      JOIN invoices i ON ii.invoice_id = i.id
      WHERE ii.invoice_id = ?${storeFilter}
      ORDER BY ii.sl_no ASC
    `, [parseInt(id), ...storeParams]);
    
    res.json({ 
      success: true, 
      items 
    });
  } catch (error) {
    logger.error('Error fetching invoice items:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
};

// Update invoice status (for payments page)
const updateInvoiceStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    
    if (!['pending', 'cleared'].includes(status)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid status. Must be pending or cleared' 
      });
    }

    // Add status column if it doesn't exist
    try {
      await db.execute('ALTER TABLE invoices ADD COLUMN status ENUM("pending", "cleared") DEFAULT "pending"');
    } catch (e) {
      // Column might already exist
    }

    const storeId = resolveStoreId(req, req.body?.store_id || req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const [result] = await db.execute(
      `UPDATE invoices SET status = ? WHERE id = ?${storeFilter}`,
      [status, parseInt(id), ...(storeId ? [storeId] : [])]
    );
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ 
        success: false, 
        error: 'Invoice not found' 
      });
    }

    res.json({ 
      success: true, 
      message: 'Invoice status updated successfully' 
    });
  } catch (error) {
    logger.error('Error updating invoice status:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
};

// Get invoices from ROS receipts that don't exist in invoices table
const getInvoicesFromRosReceipts = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    
    // Handle "all" case for full year data
    if (month === 'all' || (month && month.includes('-all'))) {
      let yearToUse;
      if (month.includes('-all')) {
        yearToUse = month.split('-')[0];
      } else {
        yearToUse = year;
      }
      
      if (!yearToUse || !/^\d{4}$/.test(yearToUse)) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid year format' 
        });
      }
      
      // Get all ROS receipts for the entire year
      const [rosReceipts] = await db.execute(`
        SELECT id, receipt_number, receipt_date, bills, created_at
        FROM ros_receipts 
        WHERE YEAR(receipt_date) = ?${storeFilter}
        ORDER BY receipt_date DESC
      `, [parseInt(yearToUse), ...storeParams]);

      const invoicesFromRos = [];

      for (const rosReceipt of rosReceipts) {
        const bills = typeof rosReceipt.bills === 'string' ? JSON.parse(rosReceipt.bills) : rosReceipt.bills;
        
        // Filter for SR (Sales Return) bills which are invoices
        const srBills = bills.filter(bill => bill.doc_type === 'SR');
        
        for (const bill of srBills) {
          // Check if this invoice already exists in invoices table
          const [existingInvoice] = await db.execute(
            `SELECT id FROM invoices WHERE invoice_number = ?${storeFilter}`,
            [bill.bill_number, ...storeParams]
          );
          
          // If it doesn't exist, add it to the list
          if (existingInvoice.length === 0) {
            invoicesFromRos.push({
              id: `ros_${rosReceipt.id}_${bill.bill_number}`, // Unique ID for frontend
              invoice_number: bill.bill_number,
              invoice_date: bill.bill_date,
              store: 'From ROS Receipt', // Default store name
              total_amount: Number(bill.amount) || 0,
              file_reference: rosReceipt.receipt_number,
              uploaded_at: rosReceipt.created_at,
              status: 'cleared', // ROS receipts are already cleared
              source: 'ros_receipt',
              ros_receipt_id: rosReceipt.id,
              ros_receipt_number: rosReceipt.receipt_number
            });
          }
        }
      }

      res.json({ 
        success: true, 
        creditNotes: invoicesFromRos 
      });
      return;
    }
    
    if (!month || !year) {
      return res.status(400).json({ 
        success: false, 
        error: 'Month and year are required' 
      });
    }

    // Get all ROS receipts for the specified month/year
    const [rosReceipts] = await db.execute(`
      SELECT id, receipt_number, receipt_date, bills, created_at
      FROM ros_receipts 
      WHERE MONTH(receipt_date) = ? AND YEAR(receipt_date) = ?${storeFilter}
      ORDER BY receipt_date DESC
    `, [parseInt(month), parseInt(year), ...storeParams]);

    const invoicesFromRos = [];

    for (const rosReceipt of rosReceipts) {
      const bills = typeof rosReceipt.bills === 'string' ? JSON.parse(rosReceipt.bills) : rosReceipt.bills;
      
      // Filter for SR (Sales Return) bills which are invoices
      const srBills = bills.filter(bill => bill.doc_type === 'SR');
      
      for (const bill of srBills) {
        // Check if this invoice already exists in invoices table
        const [existingInvoice] = await db.execute(
          `SELECT id FROM invoices WHERE invoice_number = ?${storeFilter}`,
          [bill.bill_number, ...storeParams]
        );
        
        // If it doesn't exist, add it to the list
        if (existingInvoice.length === 0) {
          invoicesFromRos.push({
            id: `ros_${rosReceipt.id}_${bill.bill_number}`, // Unique ID for frontend
            invoice_number: bill.bill_number,
            invoice_date: bill.bill_date,
            store: 'From ROS Receipt', // Default store name
            total_amount: Number(bill.amount) || 0,
            file_reference: rosReceipt.receipt_number,
            uploaded_at: rosReceipt.created_at,
            status: 'cleared', // ROS receipts are already cleared
            source: 'ros_receipt',
            ros_receipt_id: rosReceipt.id,
            ros_receipt_number: rosReceipt.receipt_number
          });
        }
      }
    }

    res.json({
      success: true,
      invoices: invoicesFromRos,
      count: invoicesFromRos.length
    });

  } catch (error) {
    logger.error('Error fetching invoices from ROS receipts:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
};

// Upload multiple invoices from a single PDF
const uploadMultipleInvoices = async (req, res) => {
  try {
    logger.debug('Received multiple invoice upload request:', {
      query: req.query,
      body: req.body,
      file: !!req.file,
      user: req.user,
    });
    
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    // Ensure we have a proper buffer
    let buffer = req.file.buffer;
    if (!Buffer.isBuffer(buffer)) {
      buffer = Buffer.from(buffer);
    }
    
    logger.debug('Upload Multiple - Buffer type:', typeof buffer, 'Is Buffer:', Buffer.isBuffer(buffer), 'Length:', buffer.length);
    
    const parsedData = await parsePdf({ kind: 'invoice', buffer, fileName: req.file?.originalname || 'invoice.pdf' });
    logger.debug('Upload Multiple - parsed invoices:', parsedData.totalInvoices);

    if (!parsedData.success) {
      return res.status(400).json({ 
        success: false, 
        error: parsedData.error || 'Failed to parse invoices' 
      });
    }

    // Process each invoice
    const storedInvoices = [];
    const successfulUploads = [];
    const failedUploads = [];

    // Admins may upload on behalf of another store via form field store_id
    const storeId = resolveStoreId(req, req.body?.store_id) || req.store_id || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store context required' });
    }

    for (const invoiceData of parsedData.invoices) {
      try {
        // Validate invoice data
        if (
          !invoiceData ||
          typeof invoiceData.invoiceNo !== 'string' ||
          !invoiceData.invoiceNo.trim() ||
          !invoiceData.invoiceDate ||
          isNaN(new Date(invoiceData.invoiceDate).getTime()) ||
          typeof invoiceData.store !== 'string' ||
          !invoiceData.store.trim() ||
          typeof invoiceData.totalAmount !== 'number' ||
          !Array.isArray(invoiceData.items) ||
          invoiceData.items.length === 0
        ) {
          throw new Error('Invalid invoice data: missing or incorrect required fields');
        }

        // Validate each item
        for (const item of invoiceData.items) {
          if (
            typeof item.slNo !== 'number' ||
            typeof item.itemCode !== 'string' ||
            !item.itemCode.trim() ||
            typeof item.itemName !== 'string' ||
            !item.itemName.trim() ||
            typeof item.hsnCode !== 'string' ||
            !item.hsnCode.trim() ||
            typeof item.qty !== 'number' ||
            item.qty <= 0 ||
            typeof item.uom !== 'string' ||
            !item.uom.trim() ||
            typeof item.rate !== 'number' ||
            item.rate <= 0 ||
            typeof item.total !== 'number' ||
            item.total <= 0
          ) {
            throw new Error(`Invalid item data: ${JSON.stringify(item)}`);
          }
        }

        // Check if invoice already exists for this store
        const [existingRows] = await db.execute(
          'SELECT id FROM invoices WHERE invoice_number = ? AND store_id = ?',
          [invoiceData.invoiceNo, storeId]
        );
        let healedStub = false;
        let invoice;
        if (existingRows.length > 0) {
          // Header-only stubs are auto-created by ROS receipt processing before
          // the real invoice PDF arrives — fill in items instead of skipping.
          const [[{ itemCount }]] = await db.execute(
            'SELECT COUNT(*) AS itemCount FROM invoice_items WHERE invoice_id = ?',
            [existingRows[0].id]
          );
          if (itemCount > 0) {
            logger.debug(`Invoice ${invoiceData.invoiceNo} already exists, skipping`);
            continue;
          }
          logger.debug(`Invoice ${invoiceData.invoiceNo} is an item-less stub, filling items`);
          healedStub = true;
          invoice = { id: existingRows[0].id };
        } else {
          // Create invoice
          invoice = new Invoice({
            invoiceNo: invoiceData.invoiceNo,
            invoiceDate: new Date(invoiceData.invoiceDate),
            store: invoiceData.store,
            totalAmount: invoiceData.totalAmount,
            totalQty: invoiceData.totalQty,
            fileReference: req.file.originalname,
            store_id: storeId,
            uploadedBy: req.user.id,
            uploadedAt: new Date()
          });

          await invoice.save();
        }

        // Create invoice items
        const invoiceItems = invoiceData.items.map(item => ({
          invoiceId: invoice.id,
          store_id: storeId,
          slNo: item.slNo,
          itemCode: item.itemCode,
          itemName: item.itemName,
          hsnCode: item.hsnCode,
          qty: item.qty,
          uom: item.uom,
          rate: item.rate,
          total: item.total,
          taxableValue: item.taxableValue,
          gstRate: item.gstRate,
          gstAmount: item.gstAmount
        }));

        await InvoiceItem.bulkCreate(invoiceItems);

        // Update stock for each item
        for (const item of invoiceData.items) {
          try {
            // Find or create product
            let product = await Product.findOne({ itemCode: item.itemCode });
            if (!product) {
              product = await Product.create({
                itemCode: item.itemCode,
                itemName: item.itemName,
                hsnCode: item.hsnCode,
                uom: item.uom,
                currentStock: 0
              });
            }

            // Create stock batch
            await StockBatch.create({
              productId: product.id,
              batchType: 'inward',
              quantity: item.qty,
              rate: item.rate,
              totalAmount: item.total,
              reference: `Invoice: ${invoiceData.invoiceNo}`,
              referenceId: invoice.id,
              referenceType: 'invoice',
              createdAt: new Date(invoiceData.invoiceDate),
              store_id: storeId
            });

            // Update product stock
            await product.update({
              currentStock: product.currentStock + item.qty
            });
          } catch (stockError) {
            logger.error(`Error updating stock for item ${item.itemCode}:`, stockError);
          }
        }

        storedInvoices.push(invoice);
        successfulUploads.push({
          invoiceNo: invoiceData.invoiceNo,
          itemsCount: invoiceData.items.length,
          totalAmount: invoiceData.totalAmount,
          healedStub
        });

      } catch (error) {
        logger.error(`Error processing invoice ${invoiceData.invoiceNo}:`, error);
        failedUploads.push({
          invoiceNo: invoiceData.invoiceNo || 'Unknown',
          error: error.message
        });
      }
    }

    let message = 'Multiple invoices processed successfully';
    if (successfulUploads.length > 0) {
      message = `${successfulUploads.length} invoice(s) uploaded successfully`;
      if (failedUploads.length > 0) {
        message += `, ${failedUploads.length} failed`;
      }
    } else if (failedUploads.length > 0) {
      message = 'All invoices failed to upload';
    }

    res.json({
      success: true,
      message,
      storedInvoices,
      successfulUploads: successfulUploads.length,
      failedUploads: failedUploads.length,
      uploadDetails: {
        successful: successfulUploads,
        failed: failedUploads
      },
      parsedData
    });

  } catch (error) {
    logger.error('Multiple invoice upload error:', error);
    res.status(500).json({ 
      success: false, 
      error: `Failed to upload invoices: ${error.message}` 
    });
  }
};

// Get total packing material costs for a month
const getTotalPackingMaterialCosts = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
    if (!month || !year) {
      return res.status(400).json({ success: false, error: 'Month and year parameters are required' });
    }

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    logger.debug(`Getting packing material costs for month=${month}, year=${year}, store_id=${storeId}`);

    // Month 0 / 'all' means full year — filter by year only
    const mNum = parseInt(month, 10);
    const yNum = parseInt(year, 10);
    const useMonth = Number.isFinite(mNum) && mNum >= 1 && mNum <= 12;
    if (!Number.isFinite(yNum)) {
      return res.status(400).json({ success: false, error: 'Valid year parameter is required' });
    }

    const dateCond = useMonth
      ? 'MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?'
      : 'YEAR(i.invoice_date) = ?';
    const dateParams = useMonth ? [mNum, yNum] : [yNum];

    // Single grouped query — sums packing-material line totals per invoice
    const [rows] = await db.execute(`
      SELECT i.id, COALESCE(SUM(ii.total), 0) AS packing_cost
      FROM invoices i
      JOIN invoice_items ii ON ii.invoice_id = i.id
      LEFT JOIN products p ON ii.item_code = p.item_code
      WHERE i.store_id = ? AND ${dateCond}
        AND LOWER(COALESCE(p.category, '')) IN ('packing_material', 'packaging', 'packing')
      GROUP BY i.id
      HAVING packing_cost > 0
    `, [storeId, ...dateParams]);

    const totalPackingCost = rows.reduce((sum, r) => sum + Number(r.packing_cost || 0), 0);
    const invoiceCount = rows.length;
    logger.debug(`Total packing cost: ${totalPackingCost}, Invoice count: ${invoiceCount}`);

    res.json({
      success: true,
      totalPackingCost,
      invoiceCount,
      month: useMonth ? mNum : 0,
      year: yNum
    });
  } catch (error) {
    logger.error('Error getting total packing material costs:', error);
    res.status(500).json({ success: false, error: 'Failed to get total packing material costs' });
  }
};

module.exports = {
  insertInvoiceRecord,
  parseMultipleInvoices,
  uploadInvoice, 
  uploadMultipleInvoices,
  verifyInvoice, 
  checkInvoice,
  checkAndUpdateInvoiceStatus,
  getInvoicesByMonth,
  getTotalPackingMaterialCosts,
  getInvoiceById,
  getInvoiceItems,
  updateInvoiceStatus,
  getInvoicesFromRosReceipts
};