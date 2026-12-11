const Return = require('../models/Return');
const Damage = require('../models/Damage');
const StockBatch = require('../models/StockBatch');
const db = require('../config/database');
const { getDemoData } = require('../middleware/demoMode');
const { istDateString, istToday } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');

const isAdminUser = (req) => ['super_admin', 'admin'].includes(req.user?.mappedRole || req.user?.role);

const getGrmReturns = async (req, res) => {
  try {
    const { date, store_id: queryStoreId } = req.query;
    // Only admins may view another store's data via ?store_id=
    const storeId = (isAdminUser(req) && queryStoreId) ? queryStoreId : (req.store_id || req.user?.store_id);
    
    // Return demo data if demo user
    if (req.isDemo) {
      const demoReturns = getDemoData('returns');
      const demoProducts = getDemoData('products');
      const demoStockBatches = getDemoData('stockBatches');
      
      const demoGrmReturns = demoReturns.filter(r => r.type === 'GRM').map((ret) => {
        const product = demoProducts.find(p => p.id === ret.product_id);
        const stockBatch = demoStockBatches.find(sb => sb.id === ret.batch_id);
        return {
          batch_id: ret.batch_id,
          product_id: ret.product_id,
          name: product?.name || 'Demo Product',
          item_code: product?.item_code || 'DEMO',
          batch_quantity: stockBatch?.quantity || 200,
          expiry_date: ret.expiry_date,
          available_quantity: ret.quantity,
          shelf_life_days: 30
        };
      });

      return res.json({ success: true, data: demoGrmReturns });
    }

    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : istToday();

    // Get items that expire exactly today (only items expiring today can be processed)
    const todayStr = targetDate;

    const query = `
      SELECT 
        sb.id as batch_id,
        sb.product_id,
        p.name,
        p.item_code,
        p.invoice_price,
        sb.quantity as batch_quantity,
        sb.expiry_date,
        sb.quantity as available_quantity,
        p.shelf_life_days
      FROM stock_batches sb
      JOIN products p ON sb.product_id = p.id
      WHERE p.is_active = 1
        AND sb.quantity > 0
        AND sb.expiry_date = ?
        ${storeId ? 'AND sb.store_id = ?' : ''}
      ORDER BY p.name
    `;
    
    const params = [todayStr];
    if (storeId) params.push(storeId);
    
    const [rows] = await db.execute(query, params);

    // Also get already processed returns for the target date
    const processedParams = [targetDate];
    if (storeId) processedParams.push(storeId);
    
    const [processedReturns] = await db.execute(
      `SELECT 
        r.id,
        r.product_id,
        r.batch_id,
        r.quantity,
        r.return_date,
        r.invoice_price,
        r.loss_amount,
        p.name,
        p.item_code,
        p.hsn_code,
        p.image_url,
        sb.expiry_date,
        sb.invoice_date,
        sb.invoice_reference
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GRM' AND r.return_date = ?
      ${storeId ? 'AND r.store_id = ?' : ''}`,
      processedParams
    );

    res.json({
      success: true,
      grmItems: rows.map(row => ({
        id: row.batch_id,
        product_id: row.product_id,
        name: row.name,
        item_code: row.item_code,
        shelf_life_days: row.shelf_life_days,
        quantity: Number(row.available_quantity),
        invoice_price: Number(row.invoice_price),
        image_url: '/placeholder.svg',
        hsn_code: '',
        grm_value: Number((row.available_quantity * row.invoice_price * 0.15).toFixed(2)),
        expiry_date: row.expiry_date,
        invoice_date: null,
        invoice_reference: null
      })),
      processedReturns: processedReturns.map(row => ({
        id: row.id,
        product_id: row.product_id,
        batch_id: row.batch_id,
        quantity: Number(row.quantity),
        return_date: row.return_date,
        invoice_price: Number(row.invoice_price),
        loss_amount: Number(row.loss_amount),
        name: row.name,
        item_code: row.item_code,
        hsn_code: row.hsn_code,
        image_url: row.image_url,
        expiry_date: row.expiry_date,
        invoice_date: row.invoice_date,
        invoice_reference: row.invoice_reference
      }))
    });
  } catch (error) {
    console.error('Error in getGrmReturns:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const processGrmReturn = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const { returnDate, items, store_id: bodyStoreId } = req.body;
    const staffId = req.user?.id;
    const storeId = resolveStoreId(req, bodyStoreId) || 1;

    if (!returnDate || !items || !Array.isArray(items) || items.length === 0) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: 'Return date and items are required' });
    }

    let totalLoss = 0;
    const processedItems = [];

    for (const item of items) {
      const { productId, batchId, quantity, invoicePrice } = item;

      if (!productId || !batchId || !quantity || !invoicePrice) {
        await connection.rollback();
        return res.status(400).json({ success: false, error: 'Invalid item data' });
      }

      // Check if sufficient stock is available
      const [stockCheck] = await connection.execute(
        `SELECT 
          sb.quantity - 
          COALESCE((SELECT SUM(si.quantity) FROM sale_items si WHERE si.batch_id = sb.id), 0) -
          COALESCE((SELECT SUM(r.quantity) FROM returns r WHERE r.batch_id = sb.id), 0) AS available
        FROM stock_batches sb WHERE sb.id = ?`,
        [batchId]
      );

      if (!stockCheck.length || stockCheck[0].available < quantity) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          error: `Insufficient stock for batch ${batchId}. Available: ${stockCheck[0]?.available || 0}`,
        });
      }

      // Calculate loss amount (15% of invoice price for GRM returns)
      const lossAmount = Number((quantity * invoicePrice * 0.15).toFixed(2));
      const rtd = 15.00; // RTD for GRM returns

      // Insert return record
      const [returnResult] = await connection.execute(
        'INSERT INTO returns (return_date, type, product_id, batch_id, quantity, invoice_price, loss_amount, rtd, staff_id, store_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [returnDate, 'GRM', productId, batchId, quantity, invoicePrice, lossAmount, rtd, staffId, storeId]
      );

      totalLoss += lossAmount;
      processedItems.push({
        returnId: returnResult.insertId,
        productId,
        batchId,
        quantity,
        lossAmount,
      });
    }

    await connection.commit();
    res.json({
      success: true,
      message: 'GRM returns processed successfully',
      summary: {
        totalItems: processedItems.length,
        totalQuantity: processedItems.reduce((sum, item) => sum + item.quantity, 0),
        totalLoss: Number(totalLoss.toFixed(2)),
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error in processGrmReturn:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
};

const getGvnDamages = async (req, res) => {
  try {
    const { date, store_id: queryStoreId } = req.query;
    const targetDate = date ? istDateString(date) : istToday();
    // Only admins may view another store's data via ?store_id=
    const storeId = (isAdminUser(req) && queryStoreId) ? queryStoreId : (req.user?.store_id);

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    // Return demo data if demo user
    if (req.isDemo) {
      const demoReturns = getDemoData('returns');
      const demoProducts = getDemoData('products');
      const demoStockBatches = getDemoData('stockBatches');
      
      const demoGvnDamages = demoReturns.filter(r => r.type === 'GVN').map((ret) => {
        const product = demoProducts.find(p => p.id === ret.product_id);
        const stockBatch = demoStockBatches.find(sb => sb.id === ret.batch_id);
        return {
          batch_id: ret.batch_id,
          product_id: ret.product_id,
          name: product?.name || 'Demo Product',
          item_code: product?.item_code || 'DEMO',
          category: product?.category || 'Demo',
          shelf_life_days: 30,
          invoice_price: ret.invoice_price,
          hsn_code: product?.hsn_code || '19059010',
          image_url: product?.image_url || null,
          batch_quantity: stockBatch?.quantity || 200,
          expiry_date: ret.expiry_date,
          invoice_date: '2026-07-05',
          invoice_reference: 'DEMO-INV-001',
          available_quantity: ret.quantity
        };
      });

      return res.json({ success: true, data: demoGvnDamages });
    }

    // Get stock received today that can be marked as damaged - filter by store_id
    const [availableStock] = await db.execute(
      `SELECT 
        sb.id as batch_id,
        sb.product_id,
        sb.quantity as batch_quantity,
        CASE 
          WHEN p.shelf_life_days IS NOT NULL AND p.shelf_life_days >= 0 THEN DATE_ADD(sb.invoice_date, INTERVAL p.shelf_life_days DAY)
          ELSE sb.expiry_date
        END AS expiry_date,
        sb.invoice_date,
        sb.invoice_reference,
        p.name,
        p.item_code,
        p.category,
        p.shelf_life_days,
        p.invoice_price,
        p.hsn_code,
        p.image_url,
        sb.quantity AS available_quantity
      FROM stock_batches sb
      JOIN products p ON sb.product_id = p.id
      WHERE sb.invoice_date = ? AND p.is_active = 1 AND sb.store_id = ?
      HAVING available_quantity > 0
      ORDER BY p.name`,
      [targetDate, storeId]
    );

    // Get already processed damages for the target date - filter by store_id
    const [processedDamages] = await db.execute(
      `SELECT 
        r.id,
        r.product_id,
        r.batch_id,
        r.quantity,
        r.return_date as damage_date,
        r.invoice_price,
        p.name,
        p.item_code,
        p.hsn_code,
        p.image_url,
        sb.expiry_date,
        sb.invoice_date,
        sb.invoice_reference
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GVN' AND r.return_date = ? AND sb.store_id = ?`,
      [targetDate, storeId]
    );

    res.json({
      success: true,
      gvnItems: availableStock.map(row => ({
        id: row.batch_id,
        product_id: row.product_id,
        name: row.name,
        item_code: row.item_code,
        category: row.category,
        shelf_life_days: row.shelf_life_days,
        quantity: Number(row.available_quantity),
        invoice_price: Number(row.invoice_price),
        image_url: row.image_url || '/placeholder.svg',
        hsn_code: row.hsn_code || '',
        expiry_date: row.expiry_date,
        invoice_date: row.invoice_date,
        invoice_reference: row.invoice_reference
      })),
      processed: processedDamages.map(row => ({
        id: row.id,
        product_id: row.product_id,
        batch_id: row.batch_id,
        name: row.name,
        item_code: row.item_code,
        quantity: Number(row.quantity),
        invoice_price: Number(row.invoice_price),
        damage_date: row.damage_date,
        image_url: row.image_url || '/placeholder.svg',
        hsn_code: row.hsn_code || '',
        expiry_date: row.expiry_date,
        invoice_date: row.invoice_date,
        invoice_reference: row.invoice_reference
      }))
    });
  } catch (error) {
    console.error('Error in getGvnDamages:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const processGvnDamage = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const { damageDate, items, store_id: bodyStoreId } = req.body;
    const staffId = req.user?.id;
    const storeId = resolveStoreId(req, bodyStoreId) || 1;

    if (!damageDate || !items || !Array.isArray(items) || items.length === 0) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: 'Damage date and items are required' });
    }

    const processedItems = [];

    for (const item of items) {
      const { productId, batchId, quantity, invoicePrice } = item;

      if (!productId || !batchId || !quantity || !invoicePrice) {
        await connection.rollback();
        return res.status(400).json({ success: false, error: 'Invalid item data' });
      }

      // Check if sufficient stock is available
      const [stockCheck] = await connection.execute(
        `SELECT 
          sb.quantity - 
          COALESCE((SELECT SUM(si.quantity) FROM sale_items si WHERE si.batch_id = sb.id), 0) -
          COALESCE((SELECT SUM(r.quantity) FROM returns r WHERE r.batch_id = sb.id), 0) AS available
        FROM stock_batches sb WHERE sb.id = ?`,
        [batchId]
      );

      if (!stockCheck.length || stockCheck[0].available < quantity) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          error: `Insufficient stock for batch ${batchId}. Available: ${stockCheck[0]?.available || 0}`,
        });
      }

      // Insert damage record (GVN has 0 loss amount and 0 RTD)
      const rtd = 0.00; // RTD for GVN returns
      const [damageResult] = await connection.execute(
        'INSERT INTO returns (return_date, type, product_id, batch_id, quantity, invoice_price, loss_amount, rtd, staff_id, store_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)',
        [damageDate, 'GVN', productId, batchId, quantity, invoicePrice, rtd, staffId, storeId]
      );

      processedItems.push({
        damageId: damageResult.insertId,
        productId,
        batchId,
        quantity,
      });
    }

    await connection.commit();
    res.json({
      success: true,
      message: 'GVN damages processed successfully',
      summary: {
        totalItems: processedItems.length,
        totalQuantity: processedItems.reduce((sum, item) => sum + item.quantity, 0),
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error in processGvnDamage:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
};

const getReturnsSummary = async (req, res) => {
  try {
    const { date } = req.params;
    const targetDate = date ? istDateString(date) : istToday();
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Return demo data if demo user
    if (req.isDemo) {
      const demoReturns = getDemoData('returns');
      const filteredReturns = demoReturns.filter(r => r.return_date === targetDate);
      
      const grmReturns = filteredReturns.filter(r => r.type === 'GRM');
      const gvnReturns = filteredReturns.filter(r => r.type === 'GVN');
      
      const grmTotalReturns = grmReturns.length;
      const grmTotalQuantity = grmReturns.reduce((sum, r) => sum + r.quantity, 0);
      const grmTotalLoss = grmReturns.reduce((sum, r) => sum + (r.loss_amount || 0), 0);
      
      const gvnTotalDamages = gvnReturns.length;
      const gvnTotalQuantity = gvnReturns.reduce((sum, r) => sum + r.quantity, 0);
      
      return res.json({
        success: true,
        date: targetDate,
        grm: {
          totalReturns: grmTotalReturns,
          totalQuantity: grmTotalQuantity,
          totalLoss: grmTotalLoss
        },
        gvn: {
          totalDamages: gvnTotalDamages,
          totalQuantity: gvnTotalQuantity
        }
      });
    }

    // Get GRM returns summary
    const [grmSummary] = await db.execute(
      `SELECT 
        COUNT(*) AS totalReturns, 
        SUM(quantity) AS totalQuantity, 
        SUM(loss_amount) AS totalLoss
      FROM returns
      WHERE type = 'GRM' AND return_date = ? ${storeFilter}`,
      [targetDate, ...storeParams]
    );

    // Get GVN damages summary
    const [gvnSummary] = await db.execute(
      `SELECT 
        COUNT(*) AS totalDamages, 
        SUM(quantity) AS totalQuantity
      FROM returns
      WHERE type = 'GVN' AND return_date = ? ${storeFilter}`,
      [targetDate, ...storeParams]
    );

    res.json({
      success: true,
      date: targetDate,
      grm: {
        totalReturns: Number(grmSummary[0].totalReturns) || 0,
        totalQuantity: Number(grmSummary[0].totalQuantity) || 0,
        totalLoss: Number(grmSummary[0].totalLoss) || 0
      },
      gvn: {
        totalDamages: Number(gvnSummary[0].totalDamages) || 0,
        totalQuantity: Number(gvnSummary[0].totalQuantity) || 0
      }
    });
  } catch (error) {
    console.error('Error in getReturnsSummary:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getReturnsDetails = async (req, res) => {
  try {
    const { date } = req.params;
    const targetDate = date ? istDateString(date) : istToday();
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Return demo data if demo user
    if (req.isDemo) {
      const demoReturns = getDemoData('returns');
      const demoProducts = getDemoData('products');
      const demoStockBatches = getDemoData('stockBatches');
      
      const filteredReturns = demoReturns.filter(r => r.return_date === targetDate);
      
      const grmReturns = filteredReturns.filter(r => r.type === 'GRM').map((ret) => {
        const product = demoProducts.find(p => p.id === ret.product_id);
        const stockBatch = demoStockBatches.find(sb => sb.id === ret.batch_id);
        return {
          id: ret.id,
          date: ret.return_date,
          quantity: ret.quantity,
          lossAmount: ret.loss_amount || 0,
          productName: product?.name || 'Demo Product',
          item_code: product?.item_code || 'DEMO',
          category: product?.category || 'Demo',
          image_url: product?.image_url || null,
          invoice_reference: stockBatch?.invoice_reference || 'DEMO-INV-001',
          invoice_date: stockBatch?.invoice_date || '2026-07-05',
          expiry_date: ret.expiry_date
        };
      });
      
      const gvnDamages = filteredReturns.filter(r => r.type === 'GVN').map((ret) => {
        const product = demoProducts.find(p => p.id === ret.product_id);
        const stockBatch = demoStockBatches.find(sb => sb.id === ret.batch_id);
        return {
          id: ret.id,
          date: ret.return_date,
          quantity: ret.quantity,
          lossAmount: ret.loss_amount || 0,
          productName: product?.name || 'Demo Product',
          item_code: product?.item_code || 'DEMO',
          category: product?.category || 'Demo',
          image_url: product?.image_url || null,
          invoice_reference: stockBatch?.invoice_reference || 'DEMO-INV-001',
          invoice_date: stockBatch?.invoice_date || '2026-07-05'
        };
      });

      return res.json({
        success: true,
        grmReturns,
        gvnDamages
      });
    }

    // Get detailed GRM returns
    const [grmReturns] = await db.execute(
      `SELECT 
        r.id,
        r.return_date as date,
        r.quantity,
        r.loss_amount as lossAmount,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        sb.invoice_reference,
        sb.invoice_date,
        sb.expiry_date
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GRM' AND r.return_date = ? ${storeFilter}
      ORDER BY r.id DESC`,
      [targetDate, ...storeParams]
    );

    // Get detailed GVN damages
    const [gvnDamages] = await db.execute(
      `SELECT 
        r.id,
        r.return_date as date,
        r.quantity,
        r.loss_amount as lossAmount,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        sb.invoice_reference,
        sb.invoice_date
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GVN' AND r.return_date = ? ${storeFilter}
      ORDER BY r.id DESC`,
      [targetDate, ...storeParams]
    );

    res.json({
      success: true,
      date: targetDate,
      grm: grmReturns.map(row => ({
        id: String(row.id),
        date: row.date,
        productName: row.productName,
        quantity: Number(row.quantity),
        reason: 'GRM Return',
        lossAmount: Number(row.lossAmount),
        itemCode: row.item_code,
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        invoiceReference: row.invoice_reference,
        invoiceDate: row.invoice_date,
        expiryDate: row.expiry_date
      })),
      gvn: gvnDamages.map(row => ({
        id: String(row.id),
        date: row.date,
        productName: row.productName,
        quantity: Number(row.quantity),
        reason: 'GVN Damage',
        lossAmount: Number(row.lossAmount),
        itemCode: row.item_code,
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        invoiceReference: row.invoice_reference,
        invoiceDate: row.invoice_date
      }))
    });
  } catch (error) {
    console.error('Error in getReturnsDetails:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getProcessedReturnsByExpiry = async (req, res) => {
  try {
    const { date } = req.params;
    const { store_id: queryStoreId } = req.query;
    const targetDate = date ? istDateString(date) : istToday();
    const storeId = resolveStoreId(req, queryStoreId);
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Get GRM returns where items had expiry_date = targetDate (regardless of when processed)
    const [grmReturns] = await db.execute(
      `SELECT
        r.id,
        r.return_date as date,
        r.quantity,
        r.loss_amount as lossAmount,
        r.credit_status,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        sb.invoice_reference,
        sb.invoice_date,
        sb.expiry_date
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GRM' AND DATE(sb.expiry_date) = ? ${storeFilter}
      ORDER BY r.id DESC`,
      [targetDate, ...storeParams]
    );

    // Get GVN damages processed on targetDate (same as before)
    const [gvnDamages] = await db.execute(
      `SELECT
        r.id,
        r.return_date as date,
        r.quantity,
        r.loss_amount as lossAmount,
        r.invoice_price as rate,
        r.credit_status,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        sb.invoice_reference,
        sb.invoice_date
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GVN' AND r.return_date = ? ${storeFilter}
      ORDER BY r.id DESC`,
      [targetDate, ...storeParams]
    );

    res.json({
      success: true,
      date: targetDate,
      grm: grmReturns.map(row => ({
        id: String(row.id),
        date: row.date,
        productName: row.productName,
        quantity: Number(row.quantity),
        reason: 'GRM Return',
        lossAmount: Number(row.lossAmount),
        itemCode: row.item_code,
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        invoiceReference: row.invoice_reference,
        invoiceDate: row.invoice_date,
        expiryDate: row.expiry_date,
        credit_status: row.credit_status || 'pending'
      })),
      gvn: gvnDamages.map(row => ({
        id: String(row.id),
        date: row.date,
        productName: row.productName,
        quantity: Number(row.quantity),
        reason: 'GVN Damage',
        lossAmount: Number(row.lossAmount),
        rate: Number(row.rate),
        itemCode: row.item_code,
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        invoiceReference: row.invoice_reference,
        invoiceDate: row.invoice_date,
        credit_status: row.credit_status || 'pending'
      }))
    });
  } catch (error) {
    console.error('Error in getProcessedReturnsByExpiry:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getItemsByExpiryDate = async (req, res) => {
  try {
    const { date } = req.params;
    const targetDate = date ? istDateString(date) : istToday();
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND sb.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Get all items (stock batches) that expire on the target date
    const [itemsWithExpiry] = await db.execute(
      `SELECT 
        sb.id as batch_id,
        sb.product_id,
        sb.quantity as batch_quantity,
        sb.expiry_date,
        sb.invoice_date,
        sb.invoice_reference,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        p.invoice_price,
        sb.quantity AS available_quantity
      FROM stock_batches sb
      JOIN products p ON sb.product_id = p.id
      WHERE DATE(sb.expiry_date) = ? AND p.is_active = 1 ${storeFilter}
      ORDER BY p.name`,
      [targetDate, ...storeParams]
    );

    res.json({
      success: true,
      date: targetDate,
      items: itemsWithExpiry.map(row => ({
        id: String(row.batch_id),
        productName: row.productName,
        availableQuantity: Number(row.available_quantity),
        batchQuantity: Number(row.batch_quantity),
        expiryDate: row.expiry_date,
        invoiceDate: row.invoice_date,
        invoiceReference: row.invoice_reference,
        itemCode: row.item_code,
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        invoicePrice: Number(row.invoice_price)
      }))
    });
  } catch (error) {
    console.error('Error in getItemsByExpiryDate:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get processed returns for credit note comparison
const getProcessedReturnsForCreditNote = async (req, res) => {
  try {
    const { date } = req.query;
    const targetDate = date ? istDateString(date) : istToday();
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Get all processed returns (both GRM and GVN) for the specific date
    const [processedReturns] = await db.execute(
      `SELECT 
        r.id,
        r.return_date,
        r.type,
        r.quantity,
        r.invoice_price,
        r.loss_amount,
        r.rtd,
        r.product_id,
        r.batch_id,
        p.name as product_name,
        p.item_code,
        p.hsn_code,
        p.category,
        p.image_url,
        sb.expiry_date,
        sb.invoice_date,
        sb.invoice_reference,
        'pending' as credit_status
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.return_date = ? ${storeFilter}
      ORDER BY r.type, p.name`,
      [targetDate, ...storeParams]
    );

    res.json({
      success: true,
      date: targetDate,
      processedReturns: processedReturns.map(row => ({
        id: String(row.id),
        returnDate: row.return_date,
        type: row.type,
        productName: row.product_name,
        itemCode: row.item_code,
        quantity: Number(row.quantity),
        invoicePrice: Number(row.invoice_price),
        lossAmount: Number(row.loss_amount),
        rtd: Number(row.rtd),
        productId: String(row.product_id),
        batchId: String(row.batch_id),
        hsnCode: row.hsn_code || '',
        category: row.category,
        imageUrl: row.image_url || '/placeholder.svg',
        expiryDate: row.expiry_date,
        invoiceDate: row.invoice_date,
        invoiceReference: row.invoice_reference,
        creditStatus: row.credit_status
      }))
    });
  } catch (error) {
    console.error('Error in getProcessedReturnsForCreditNote:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Update credit status for processed returns
const updateCreditStatus = async (req, res) => {
  try {
    const { returnIds, status } = req.body;
    
    if (!returnIds || !Array.isArray(returnIds) || returnIds.length === 0) {
      return res.status(400).json({ success: false, error: 'Return IDs are required' });
    }
    
    if (!status || !['pending', 'received'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Status must be pending or received' });
    }

    // Update credit status for multiple returns - scoped to the caller's store
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    const placeholders = returnIds.map(() => '?').join(',');
    const [result] = await db.execute(
      `UPDATE returns SET credit_status = ? WHERE id IN (${placeholders})${storeFilter}`,
      [status, ...returnIds, ...storeParams]
    );

    res.json({
      success: true,
      message: `Credit status updated to ${status} for ${result.affectedRows} returns`,
      affectedRows: result.affectedRows
    });
  } catch (error) {
    console.error('Error in updateCreditStatus:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Process credit note and match with returns
const processCreditNote = async (req, res) => {
  try {
    const { creditNoteData, date } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    
    if (!creditNoteData || !Array.isArray(creditNoteData) || creditNoteData.length === 0) {
      return res.status(400).json({ success: false, error: 'Credit note data is required' });
    }
    
    if (!date) {
      return res.status(400).json({ success: false, error: 'Date is required' });
    }

    const targetDate = istDateString(date);

    // Get processed returns for the date range (we'll filter by item-specific dates)
    const [processedReturns] = await db.execute(
      `SELECT 
        r.id,
        r.return_date,
        r.type,
        r.quantity,
        r.invoice_price,
        r.loss_amount,
        r.rtd,
        p.item_code,
        sb.expiry_date
      FROM returns r
      JOIN products p ON r.product_id = p.id
      LEFT JOIN stock_batches sb ON r.stock_batch_id = sb.id
      WHERE r.credit_status = 'pending' ${storeFilter}
      ORDER BY p.item_code`,
      storeParams
    );

    const matches = [];
    const unmatchedCreditItems = [];
    const unmatchedReturns = [...processedReturns];

    // Match credit note items with processed returns
    for (const creditItem of creditNoteData) {
      const { itemCode, quantity, rtd, returnDate } = creditItem;
      
      // Find matching return based on item code, RTD, and date
      const matchingReturnIndex = unmatchedReturns.findIndex(returnItem => {
        const itemCodeMatch = returnItem.item_code === itemCode;
        const rtdMatch = Math.abs(returnItem.rtd - rtd) < 0.01; // Allow small floating point differences
        
        // For GRM (rtd = 15.00), match by expiry_date
        // For GVN (rtd = 0.00), match by return_date
        let dateMatch = false;
        if (rtd === 15.00) {
          // GRM: match expiry_date with returnDate
          const expiryDate = returnItem.expiry_date ? istDateString(returnItem.expiry_date) : null;
          dateMatch = expiryDate === returnDate;
        } else {
          // GVN: match return_date with returnDate
          const returnDateFormatted = istDateString(returnItem.return_date);
          dateMatch = returnDateFormatted === returnDate;
        }
        
        return itemCodeMatch && rtdMatch && dateMatch;
      });
      
      if (matchingReturnIndex !== -1) {
        const matchingReturn = unmatchedReturns[matchingReturnIndex];
        
        // Check if quantities match
        if (matchingReturn.quantity === quantity) {
          matches.push({
            returnId: matchingReturn.id,
            itemCode,
            quantity,
            rtd,
            type: matchingReturn.type,
            status: 'perfect_match'
          });
          unmatchedReturns.splice(matchingReturnIndex, 1); // Remove from unmatched
        } else {
          matches.push({
            returnId: matchingReturn.id,
            itemCode,
            creditQuantity: quantity,
            returnQuantity: matchingReturn.quantity,
            rtd,
            type: matchingReturn.type,
            status: 'quantity_mismatch'
          });
          unmatchedReturns.splice(matchingReturnIndex, 1); // Remove from unmatched
        }
      } else {
        unmatchedCreditItems.push({
          itemCode,
          quantity,
          rtd,
          status: 'no_matching_return'
        });
      }
    }

    // Update credit status for perfect matches
    const perfectMatchIds = matches
      .filter(match => match.status === 'perfect_match')
      .map(match => match.returnId);

    if (perfectMatchIds.length > 0) {
      const placeholders = perfectMatchIds.map(() => '?').join(',');
      await db.execute(
        `UPDATE returns SET credit_status = 'received' WHERE id IN (${placeholders})`,
        perfectMatchIds
      );
    }

    res.json({
      success: true,
      message: `Credit note processed for ${targetDate}`,
      summary: {
        totalCreditItems: creditNoteData.length,
        perfectMatches: matches.filter(m => m.status === 'perfect_match').length,
        quantityMismatches: matches.filter(m => m.status === 'quantity_mismatch').length,
        unmatchedCreditItems: unmatchedCreditItems.length,
        unmatchedReturns: unmatchedReturns.length,
        statusUpdated: perfectMatchIds.length
      },
      matches,
      unmatchedCreditItems,
      unmatchedReturns: unmatchedReturns.map(item => ({
        id: item.id,
        itemCode: item.item_code,
        quantity: item.quantity,
        rtd: item.rtd,
        type: item.type
      }))
    });
  } catch (error) {
    console.error('Error in processCreditNote:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getPendingReturns = async (req, res) => {
  try {
    const { month, store_id: queryStoreId } = req.query;
    const storeId = resolveStoreId(req, queryStoreId);
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    console.log(`Backend received month parameter: ${month}`);
    
    if (!month) {
      return res.status(400).json({ 
        success: false, 
        error: 'Month parameter is required (YYYY-MM format)' 
      });
    }

    // Handle "all" case for full year data
    if (month.includes('-all')) {
      const year = month.split('-')[0];
      if (!/^\d{4}$/.test(year)) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid year format' 
        });
      }

      // Get all pending returns for the entire year
      const [grmReturns] = await db.execute(`
        SELECT 
          r.id,
          r.product_id,
          r.quantity,
          r.return_date,
          r.rtd,
          p.name,
          p.item_code
        FROM returns r
        JOIN products p ON r.product_id = p.id
        WHERE r.type = 'GRM'
          AND r.credit_status = 'pending'
          AND YEAR(r.return_date) = ?
          ${storeFilter}
        ORDER BY r.return_date DESC, r.id DESC
      `, [year, ...storeParams]);

      const [gvnDamages] = await db.execute(`
        SELECT 
          r.id,
          r.product_id,
          r.quantity,
          r.return_date,
          r.rtd,
          p.name,
          p.item_code
        FROM returns r
        JOIN products p ON r.product_id = p.id
        WHERE r.type = 'GVN'
          AND r.credit_status = 'pending'
          AND YEAR(r.return_date) = ?
          ${storeFilter}
        ORDER BY r.return_date DESC, r.id DESC
      `, [year, ...storeParams]);

      // Group and aggregate items to remove duplicates
      const groupItems = (items) => {
        const grouped = {};
        items.forEach(row => {
          const key = `${row.product_id}-${row.return_date}`;
          if (!grouped[key]) {
            grouped[key] = {
              id: row.id,
              product_id: row.product_id,
              name: row.name,
              item_code: row.item_code,
              quantity: 0,
              return_date: row.return_date,
              rtd: row.rtd
            };
          }
          grouped[key].quantity += row.quantity;
        });
        return Object.values(grouped);
      };

      const groupedGrm = groupItems(grmReturns);
      const groupedGvn = groupItems(gvnDamages);

      console.log(`Found ${grmReturns.length} GRM returns and ${gvnDamages.length} GVN returns for year ${year}`);
      console.log(`After grouping: ${groupedGrm.length} GRM and ${groupedGvn.length} GVN`);

      res.json({
        success: true,
        data: {
          grm: groupedGrm.map(row => ({
            id: row.id,
            product_id: row.product_id,
            name: row.name,
            item_code: row.item_code,
            quantity: row.quantity,
            return_date: row.return_date,
            rtd: row.rtd
          })),
          gvn: groupedGvn.map(row => ({
            id: row.id,
            product_id: row.product_id,
            name: row.name,
            item_code: row.item_code,
            quantity: row.quantity,
            return_date: row.return_date,
            rtd: row.rtd
          })),
          month,
          totalPending: groupedGrm.length + groupedGvn.length
        }
      });
      return;
    }

    // Validate month format (YYYY-MM)
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid month format. Use YYYY-MM format' 
      });
    }

    // Get all pending returns for the specified month
    const [grmReturns] = await db.execute(`
      SELECT 
        r.id,
        r.product_id,
        r.quantity,
        r.return_date,
        r.rtd,
        p.name,
        p.item_code
      FROM returns r
      JOIN products p ON r.product_id = p.id
      WHERE r.type = 'GRM'
        AND r.credit_status = 'pending'
        AND DATE_FORMAT(r.return_date, '%Y-%m') = ?
        ${storeFilter}
      ORDER BY r.return_date DESC, r.id DESC
    `, [month, ...storeParams]);

    const [gvnDamages] = await db.execute(`
      SELECT 
        r.id,
        r.return_date as date,
        r.quantity,
        r.loss_amount as lossAmount,
        r.invoice_price as rate,
        r.credit_status,
        p.name as productName,
        p.item_code,
        p.category,
        p.image_url,
        sb.invoice_reference,
        sb.invoice_date,
        r.rtd
      FROM returns r
      JOIN products p ON r.product_id = p.id
      JOIN stock_batches sb ON r.batch_id = sb.id
      WHERE r.type = 'GVN'
        AND r.credit_status = 'pending'
        AND DATE_FORMAT(r.return_date, '%Y-%m') = ?
        ${storeFilter}
      ORDER BY r.return_date DESC, r.id DESC
    `, [month, ...storeParams]);

    // Group and aggregate items to remove duplicates
    const groupItems = (items) => {
      const grouped = items.reduce((acc, item) => {
        const key = `${item.productName}_${item.date}`;
        if (acc[key]) {
          acc[key].quantity += item.quantity;
          acc[key].lossAmount += item.lossAmount;
          if (item.rate) acc[key].rate += item.rate;
        } else {
          acc[key] = { ...item };
        }
        return acc;
      }, {});
      return Object.values(grouped);
    };

    const groupedGrm = groupItems(grmReturns);
    const groupedGvn = groupItems(gvnDamages);

    console.log(`Found ${grmReturns.length} GRM returns and ${gvnDamages.length} GVN returns for month ${month}`);
    console.log(`After grouping: ${groupedGrm.length} GRM and ${groupedGvn.length} GVN`);

    res.json({
      success: true,
      data: {
        grm: groupedGrm.map(row => ({
          id: row.id,
          date: row.date,
          quantity: row.quantity,
          lossAmount: row.lossAmount,
          credit_status: row.credit_status || 'pending',
          productName: row.productName,
          itemCode: row.item_code,
          category: row.category,
          imageUrl: row.image_url,
          invoiceReference: row.invoice_reference,
          invoiceDate: row.invoice_date,
          expiryDate: row.expiry_date,
          rtd: row.rtd
        })),
        gvn: groupedGvn.map(row => ({
          id: row.id,
          date: row.date,
          quantity: row.quantity,
          lossAmount: row.lossAmount,
          rate: row.rate,
          credit_status: row.credit_status || 'pending',
          productName: row.productName,
          itemCode: row.item_code,
          category: row.category,
          imageUrl: row.image_url,
          invoiceReference: row.invoice_reference,
          invoiceDate: row.invoice_date,
          rtd: row.rtd
        }))
      },
      month,
      totalPending: groupedGrm.length + groupedGvn.length
    });

  } catch (error) {
    console.error('Error fetching pending returns:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch pending returns' 
    });
  }
};

// Get returns for a specific date (for historical sales editing)
const getReturnsByDate = async (req, res) => {
  try {
    const { date } = req.query;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? 'AND r.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Return demo data if demo user
    if (req.isDemo) {
      const demoReturns = getDemoData('returns');
      const demoProducts = getDemoData('products');
      const demoStockBatches = getDemoData('stockBatches');
      
      const filteredReturns = demoReturns.filter(r => r.return_date === date).map((ret) => {
        const product = demoProducts.find(p => p.id === ret.product_id);
        const stockBatch = demoStockBatches.find(sb => sb.id === ret.batch_id);
        return {
          id: ret.id,
          product_id: ret.product_id,
          quantity: ret.quantity,
          invoice_price: ret.invoice_price,
          return_date: ret.return_date,
          type: ret.type,
          name: product?.name || 'Demo Product',
          item_code: product?.item_code || 'DEMO',
          category: product?.category || 'Demo',
          shelf_life_days: 30,
          image_url: product?.image_url || null,
          batch_id: ret.batch_id,
          expiry_date: ret.expiry_date
        };
      });
      return res.json({ success: true, data: filteredReturns });
    }

    const [rows] = await db.execute(
      `SELECT 
        r.id,
        r.product_id,
        r.quantity,
        r.invoice_price,
        r.return_date,
        r.type,
        p.name,
        p.item_code,
        p.category,
        p.shelf_life_days,
        p.image_url,
        sb.id as batch_id,
        sb.expiry_date
       FROM returns r
       JOIN products p ON r.product_id = p.id
       LEFT JOIN stock_batches sb ON r.batch_id = sb.id
       WHERE r.return_date = ? AND r.type IN ('GRM', 'GVN') ${storeFilter}
       ORDER BY r.id ASC`,
      [date, ...storeParams]
    );

    res.json({
      success: true,
      data: rows.map(row => ({
        id: row.id,
        product_id: row.product_id,
        quantity: Number(row.quantity),
        invoice_price: Number(row.invoice_price),
        return_date: row.return_date,
        type: row.type,
        name: row.name,
        item_code: row.item_code,
        category: row.category,
        shelf_life_days: row.shelf_life_days,
        image_url: row.image_url,
        batch_id: row.batch_id,
        expiry_date: row.expiry_date
      }))
    });

  } catch (error) {
    console.error('Error fetching returns by date:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to fetch returns' 
    });
  }
};

module.exports = {
  getGrmReturns,
  processGrmReturn,
  getGvnDamages,
  processGvnDamage,
  getReturnsSummary,
  getReturnsDetails,
  getProcessedReturnsByExpiry,
  getItemsByExpiryDate,
  getProcessedReturnsForCreditNote,
  updateCreditStatus,
  processCreditNote,
  getPendingReturns,
  getReturnsByDate,
};