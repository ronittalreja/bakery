// File: backend/routes/add-sales.js
const express = require('express');
const router = express.Router();
const StockBatch = require('../models/StockBatch');
const Sale = require('../models/Sale');
const db = require('../config/database');
const { getDemoData } = require('../middleware/demoMode');
const { istDateString, istDateTimeString } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');

// Get available stock for add sales (excluding already sold items, including GRM processed items)
router.get('/available-stock', async (req, res) => {
  try {
    const { date, store_id: queryStoreId } = req.query;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Valid date is required' });
    }
    // Admins may view another store's stock via ?store_id=
    const storeId = resolveStoreId(req, queryStoreId);

    // Return demo data if demo user
    if (req.isDemo) {
      const demoProducts = getDemoData('products');
      const demoStockBatches = getDemoData('stockBatches');
      const demoSales = getDemoData('sales');
      const demoReturns = getDemoData('returns');
      
      // Calculate sold quantities from demo sales for the date
      const soldMap = new Map();
      demoSales.forEach(sale => {
        const saleDate = istDateString(sale.sale_date);
        if (saleDate === date) {
          sale.items.forEach(item => {
            const key = `${item.item_id}-${item.batch_id}`;
            soldMap.set(key, (soldMap.get(key) || 0) + item.quantity);
          });
        }
      });
      
      // Calculate GRM quantities from demo returns for the date
      const grmMap = new Map();
      demoReturns.forEach(ret => {
        if (ret.return_date === date && ret.type === 'GRM') {
          const key = `${ret.product_id}-${ret.batch_id}`;
          grmMap.set(key, (grmMap.get(key) || 0) + ret.quantity);
        }
      });
      
      // Map demo data to match the expected format
      const processedStock = demoProducts.map(product => {
        const stockBatch = demoStockBatches.find(sb => sb.product_id === product.id);
        const key = `${product.id}-${stockBatch?.id}`;
        const soldQty = soldMap.get(key) || 0;
        const grmQty = grmMap.get(key) || 0;
        const remainingQty = Math.max(0, (stockBatch?.quantity || 200) - soldQty);
        const availableQty = remainingQty + grmQty;
        
        return {
          id: stockBatch?.id || product.id,
          product_id: product.id,
          name: product.name,
          item_code: product.item_code,
          hsn_code: product.hsn_code,
          invoice_price: product.invoice_price,
          sale_price: product.sale_price,
          grm_value: product.grm_value,
          category: product.category,
          image_url: product.image_url,
          shelf_life_days: 30,
          quantity: availableQty,
          original_quantity: stockBatch?.quantity || 200,
          sold_quantity: soldQty,
          grm_quantity: grmQty,
          is_grm_restored: grmQty > 0,
          expiry_date: stockBatch?.expiry_date || '2026-08-05',
          invoice_date: stockBatch?.invoice_date || '2026-07-05',
          invoice_reference: stockBatch?.invoice_reference || 'DEMO-INV-001'
        };
      }).filter(stock => stock.quantity > 0);

      return res.json({ success: true, data: processedStock });
    }

    // Get available stock for the specific date
    const availableStock = await StockBatch.getAvailableStock({ date, storeId });
    const storeFilter = storeId ? ' AND s.store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];

    // Get already sold items for that date to exclude them
    const [soldItems] = await db.execute(`
      SELECT si.item_id as product_id, si.batch_id, SUM(si.quantity) as sold_quantity
      FROM sales s
      JOIN sale_items si ON s.id = si.sale_id
      WHERE DATE(s.sale_date) = ?${storeFilter}
      GROUP BY si.item_id, si.batch_id
    `, [date, ...storeParams]);

    // Get GRM processed items for that date to include them
    const [grmProcessedItems] = await db.execute(`
      SELECT r.product_id, r.batch_id, r.quantity as grm_quantity
      FROM returns r
      WHERE r.type = 'GRM' AND r.return_date = ?${storeId ? ' AND r.store_id = ?' : ''}
    `, storeId ? [date, storeId] : [date]);

    // Create maps for quick lookup
    const soldMap = new Map();
    soldItems.forEach(item => {
      soldMap.set(`${item.product_id}-${item.batch_id}`, item.sold_quantity);
    });

    const grmMap = new Map();
    grmProcessedItems.forEach(item => {
      const key = `${item.product_id}-${item.batch_id}`;
      grmMap.set(key, (grmMap.get(key) || 0) + item.grm_quantity);
    });

    // Process available stock
    const processedStock = [];
    for (const stock of availableStock) {
      const key = `${stock.product_id}-${stock.id}`;
      const soldQty = soldMap.get(key) || 0;
      const grmQty = grmMap.get(key) || 0;
      
      // Calculate remaining quantity after sales
      const remainingQty = Math.max(0, stock.quantity - soldQty);
      
      // Add GRM quantity back if items were processed
      const availableQty = remainingQty + grmQty;
      
      console.log(`🔍 Processing stock ${stock.name}: stock=${stock.quantity}, sold=${soldQty}, grm=${grmQty}, available=${availableQty}`);
      
      if (availableQty > 0) {
        processedStock.push({
          ...stock,
          quantity: availableQty,
          original_quantity: stock.quantity,
          sold_quantity: soldQty,
          grm_quantity: grmQty,
          is_grm_restored: grmQty > 0
        });
      }
    }

    res.json({
      success: true,
      data: processedStock
    });
  } catch (error) {
    console.error('Error in get available stock for add sales:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Record sale with GRM reduction logic
router.post('/record', async (req, res) => {
  // Prevent demo users from recording real sales, but store in demo data
  if (req.isDemo) {
    const { saleDate, items, paymentType, totalAmount } = req.body;
    const { getDemoData, demoData } = require('../middleware/demoMode');
    
    // Store the sale in demo data
    const newSale = {
      id: 5000 + demoData.sales.length,
      sale_date: saleDate,
      total_amount: totalAmount,
      payment_type: paymentType,
      staff_id: 0,
      product_mrp_total: 0,
      decoration_mrp_total: 0,
      product_cost_total: 0,
      decoration_cost_total: 0,
      total_cost: 0,
      items: items.map((item, index) => ({
        id: 6000 + demoData.sales.length * 10 + index,
        sale_id: 5000 + demoData.sales.length,
        item_id: item.productId,
        batch_id: item.batchId,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        total_price: item.totalPrice,
        name: item.name,
        item_code: item.itemCode || 'DEMO'
      }))
    };
    
    // Calculate totals
    newSale.items.forEach(item => {
      newSale.total_amount += item.total_price;
      newSale.product_mrp_total += item.total_price;
    });
    
    demoData.sales.push(newSale);
    return res.json({ success: true, message: 'Demo sale recorded', saleId: newSale.id });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const { saleDate, items, paymentType, totalAmount } = req.body;
    const staffId = req.user?.id || 0;

    if (!saleDate || !items || !Array.isArray(items) || items.length === 0) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    }

    // Convert to MySQL DATETIME in IST (handles ISO-with-Z and naive local input)
    const mysqlDateTime = istDateTimeString(saleDate);
    console.log(`add-sales sale_date: ${saleDate} -> ${mysqlDateTime}`);
    
    // Create sale record
    const saleResult = await Sale.create({
      saleDate: mysqlDateTime,
      totalAmount,
      paymentType,
      staffId,
      // Admins may record on behalf of another store via body.store_id/storeId
      storeId: resolveStoreId(req, req.body?.storeId ?? req.body?.store_id) || req.user?.store_id || req.store_id || null
    }, connection);

    const saleId = saleResult.saleId;

    // Process each item
    for (const item of items) {
      const { productId, quantity, batchId, unitPrice, totalPrice, name, itemType = 'product' } = item;

      if (itemType === 'decoration') {
        // Handle decoration items
        const [decorationCheck] = await connection.execute(`
          SELECT stock_quantity
          FROM decorations
          WHERE id = ?
        `, [productId]);

        const availableStock = Number(decorationCheck[0]?.stock_quantity || 0);

        // Get already sold quantity for this decoration on this date
        const [soldCheck] = await connection.execute(`
          SELECT SUM(si.quantity) as sold_quantity
          FROM sales s
          JOIN sale_items si ON s.id = si.sale_id
          WHERE si.item_id = ? AND si.item_type = 'decoration' AND DATE(s.sale_date) = DATE(?)
        `, [productId, saleDate]);

        const soldQuantity = Number(soldCheck[0]?.sold_quantity || 0);
        const remainingStock = availableStock - soldQuantity;

        // Validate stock availability
        if (quantity > remainingStock) {
          await connection.rollback();
          return res.status(400).json({ 
            success: false, 
            error: `Insufficient stock for ${name}. Available: ${remainingStock}, Required: ${quantity}` 
          });
        }

        // Create sale item record
        await Sale.createSaleItem({
          saleId,
          productId,
          batchId: null,
          quantity,
          unitPrice,
          totalPrice,
          name,
          itemType: 'decoration'
        }, connection);

        // Update decoration stock
        await connection.execute(`
          UPDATE decorations
          SET stock_quantity = stock_quantity - ?
          WHERE id = ?
        `, [quantity, productId]);

      } else {
        // Handle product items
        // Check if this is a GRM processed item
        const [grmCheck] = await connection.execute(`
          SELECT SUM(r.quantity) as total_grm_quantity
          FROM returns r
          WHERE r.type = 'GRM' AND r.product_id = ? AND r.batch_id = ? AND r.return_date = DATE(?)
        `, [productId, batchId, saleDate]);

        const totalGrmQuantity = Number(grmCheck[0]?.total_grm_quantity || 0);

        // Get available stock quantity
        const [stockCheck] = await connection.execute(`
          SELECT quantity
          FROM stock_batches
          WHERE id = ? AND product_id = ?
        `, [batchId, productId]);

        const availableStock = Number(stockCheck[0]?.quantity || 0);

        // Get already sold quantity for this batch on this date
        const [soldCheck] = await connection.execute(`
          SELECT SUM(si.quantity) as sold_quantity
          FROM sales s
          JOIN sale_items si ON s.id = si.sale_id
          WHERE si.batch_id = ? AND si.item_id = ? AND si.item_type = 'product' AND DATE(s.sale_date) = DATE(?)
        `, [batchId, productId, saleDate]);

        const soldQuantity = Number(soldCheck[0]?.sold_quantity || 0);

        // Calculate remaining stock after previous sales
        const remainingStock = availableStock - soldQuantity;

        // Determine if we need to reduce GRM and how much to deduct from stock
        let grmReduction = 0;
        let stockDeduction = quantity;

        if (totalGrmQuantity > 0) {
          // We have GRM processed items, reduce GRM first
          grmReduction = Math.min(quantity, totalGrmQuantity);
          stockDeduction = quantity - grmReduction;
        }

        // Validate stock availability
        if (stockDeduction > remainingStock) {
          await connection.rollback();
          return res.status(400).json({ 
            success: false, 
            error: `Insufficient stock for ${name}. Available: ${remainingStock}, Required: ${stockDeduction}` 
          });
        }

        // Create sale item record
        await Sale.createSaleItem({
          saleId,
          productId,
          batchId,
          quantity,
          unitPrice,
          totalPrice,
          name,
          itemType: 'product'
        }, connection);

        // Reduce stock if needed
        if (stockDeduction > 0) {
          await StockBatch.deductQuantity(batchId, stockDeduction, connection);
        }

        // Reduce GRM if needed
        if (grmReduction > 0) {
          // Find and update GRM records
          const [grmRecords] = await connection.execute(`
            SELECT id, quantity
            FROM returns
            WHERE type = 'GRM' AND r.product_id = ? AND r.batch_id = ? AND r.return_date = DATE(?)
            ORDER BY id ASC
          `, [productId, batchId, saleDate]);

          let remainingReduction = grmReduction;
          for (const record of grmRecords) {
            if (remainingReduction <= 0) break;

            const reduction = Math.min(remainingReduction, record.quantity);
            await connection.execute(`
              UPDATE returns
              SET quantity = quantity - ?,
              loss_amount = loss_amount - (? * invoice_price * 0.15)
              WHERE id = ?
            `, [reduction, reduction, record.id]);

            // Delete record if quantity becomes 0
            await connection.execute(`
              DELETE FROM returns WHERE quantity <= 0 AND id = ?
            `, [record.id]);

            remainingReduction -= reduction;
          }
        }
      }
    }

    await connection.commit();
    res.json({
      success: true,
      message: 'Sale recorded successfully',
      saleId
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error in add sales record:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
});

module.exports = router;
