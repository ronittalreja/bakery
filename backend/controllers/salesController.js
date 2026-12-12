const express = require('express');
const router = express.Router();
const Sale = require('../models/Sale');
const StockBatch = require('../models/StockBatch');
const { updateDecorationStock, getDecorationForSale } = require('./decorationsController');
const db = require('../config/database');
const { getDemoData, demoData } = require('../middleware/demoMode');
const { istDateString, istDateTimeString, istMonth, istToday, addDays: addDaysIST } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');

// Record a Sale (supports FEFO allocation when batchId not provided)
const recordSale = async (req, res) => {
  const { 
    saleDate, 
    items, 
    paymentType, 
    totalAmount,
    productMRPTotal = 0,
    decorationMRPTotal = 0,
    productCostTotal = 0,
    decorationCostTotal = 0,
    totalCost = 0,
    isHistorical = false
  } = req.body;
  const staffId = req.user?.id || 0;
  // Admins may record a sale on behalf of another store via body.store_id
  const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id || 1;

  // Handle demo user separately - use demo data instead of database
  if (req.isDemo) {
    try {
      console.log('Demo sale request:', { items, totalAmount, paymentType });
      
      // Validate required fields
      const amountNum = Number(totalAmount);
      if (
        !saleDate ||
        !Array.isArray(items) ||
        items.length === 0 ||
        !paymentType ||
        !Number.isFinite(amountNum)
      ) {
        return res.status(400).json({ success: false, error: 'Missing required fields' });
      }

      const allocatedItems = [];
      const decorationItems = [];

      for (const item of items) {
        if (!item.productId || !item.quantity) {
          return res.status(400).json({ success: false, error: 'Invalid item data: productId and quantity are required' });
        }

        // Check if this is a decoration item
        // First try to find by decoration id (numeric ID)
        let decoration = demoData.decorations.find(d => d.id === item.productId);
        
        // If not found, try to find by sku (string ID from frontend)
        if (!decoration) {
          decoration = demoData.decorations.find(d => d.sku === item.productId || d.sku === String(item.productId));
        }
        
        // If still not found, try to find by name
        if (!decoration && item.name) {
          decoration = demoData.decorations.find(d => d.name === item.name);
        }
        
        if (decoration) {
          // Handle decoration item
          if (decoration.stock_quantity < Number(item.quantity)) {
            return res.status(400).json({ 
              success: false, 
              error: `Insufficient stock for decoration ${decoration.name}. Available: ${decoration.stock_quantity}, Requested: ${item.quantity}` 
            });
          }
          
          const unitPrice = Number(item.unitPrice);
          const totalPrice = Number(item.totalPrice ?? unitPrice * Number(item.quantity));
          if (!unitPrice || totalPrice <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid pricing for decoration item' });
          }
          
          decorationItems.push({
            decorationId: item.productId,
            quantity: Number(item.quantity),
            unitPrice,
            totalPrice,
            name: decoration.name
          });
          continue;
        }

        // Handle regular product items - validate against demo stock batches
        // First try to find by product_id (numeric ID)
        let stockBatch = demoData.stockBatches.find(sb => sb.product_id === item.productId);
        
        // If not found, try to find by item_code (string ID from frontend)
        if (!stockBatch) {
          const product = demoData.products.find(p => p.item_code === item.productId || p.id === item.productId);
          if (product) {
            stockBatch = demoData.stockBatches.find(sb => sb.product_id === product.id);
            console.log(`Found product by item_code/id: ${item.productId} -> product_id: ${product.id}`);
          }
        }
        
        // If still not found, try to find by batch ID (frontend might send batchId)
        if (!stockBatch) {
          stockBatch = demoData.stockBatches.find(sb => sb.id === item.productId || sb.id === Number(item.productId));
          if (stockBatch) {
            console.log(`Found stock batch by ID: ${item.productId} -> batch_id: ${stockBatch.id}`);
          }
        }
        
        // If still not found, try to find by product name
        if (!stockBatch && item.name) {
          const product = demoData.products.find(p => p.name === item.name);
          if (product) {
            stockBatch = demoData.stockBatches.find(sb => sb.product_id === product.id);
            console.log(`Found product by name: ${item.name} -> product_id: ${product.id}`);
          }
        }
        
        console.log(`Stock batch lookup for item ${item.productId}:`, {
          itemProductId: item.productId,
          itemName: item.name,
          foundStockBatch: stockBatch ? stockBatch.id : null,
          availableQuantity: stockBatch ? stockBatch.quantity : 0,
          requestedQuantity: Number(item.quantity)
        });
        
        if (!stockBatch) {
          return res.status(400).json({ success: false, error: `No stock found for product ${item.name || item.productId}` });
        }

        if (stockBatch.quantity < Number(item.quantity)) {
          return res.status(400).json({ 
            success: false, 
            error: `Insufficient stock for product ${item.name || item.productId}. Available: ${stockBatch.quantity}, Requested: ${item.quantity}` 
          });
        }

        const unitPrice = Number(item.unitPrice);
        const totalPrice = Number(item.totalPrice ?? unitPrice * Number(item.quantity));
        if (!unitPrice || totalPrice <= 0) {
          return res.status(400).json({ success: false, error: 'Invalid pricing for item' });
        }

        allocatedItems.push({
          productId: stockBatch.product_id,
          batchId: stockBatch.id,
          quantity: Number(item.quantity),
          unitPrice,
          totalPrice,
          name: item.name || ''
        });
      }

      // Create sale record in demo data
      let saleDateTime;
      if (isHistorical) {
        saleDateTime = istDateTimeString(saleDate);
      } else {
        saleDateTime = istDateTimeString();
      }

      const newSaleId = 5000 + demoData.sales.length;
      const newSale = {
        id: newSaleId,
        sale_date: saleDateTime,
        total_amount: totalAmount,
        payment_type: paymentType,
        staff_id: staffId,
        product_mrp_total: productMRPTotal,
        decoration_mrp_total: decorationMRPTotal,
        product_cost_total: productCostTotal,
        decoration_cost_total: decorationCostTotal,
        total_cost: totalCost,
        items: []
      };

      // Add sale items and update demo stock
      for (const item of allocatedItems) {
        const newItemId = 6000 + demoData.sales.length * 10 + newSale.items.length;
        newSale.items.push({
          id: newItemId,
          sale_id: newSaleId,
          item_id: item.productId,
          batch_id: item.batchId,
          quantity: item.quantity,
          unit_price: item.unitPrice,
          total_price: item.totalPrice,
          name: item.name,
          item_type: 'product'
        });

        // Update demo stock batch quantity
        const stockBatch = demoData.stockBatches.find(sb => sb.id === item.batchId);
        if (stockBatch && !isHistorical) {
          stockBatch.quantity -= item.quantity;
          
          // Reset stock to 200 if it reaches 1 or below
          if (stockBatch.quantity <= 1) {
            stockBatch.quantity = 200;
            console.log(`Stock reset for product ${stockBatch.product_id} to 200`);
          }
        }
      }

      // Handle decoration items
      for (const item of decorationItems) {
        const newItemId = 6000 + demoData.sales.length * 10 + newSale.items.length;
        newSale.items.push({
          id: newItemId,
          sale_id: newSaleId,
          item_id: item.decorationId,
          batch_id: null,
          quantity: item.quantity,
          unit_price: item.unitPrice,
          total_price: item.totalPrice,
          name: item.name,
          item_type: 'decoration'
        });

        // Update demo decoration stock
        const decoration = demoData.decorations.find(d => d.id === item.decorationId);
        if (decoration && !isHistorical) {
          decoration.stock_quantity -= item.quantity;
          
          // Reset decoration stock to 100 if it reaches 1 or below
          if (decoration.stock_quantity <= 1) {
            decoration.stock_quantity = 100;
            console.log(`Decoration stock reset for ${decoration.name} to 100`);
          }
        }
      }

      demoData.sales.push(newSale);
      return res.json({ success: true });
    } catch (error) {
      console.error('Demo sale error:', error);
      return res.status(500).json({ success: false, error: error.message || 'Failed to record demo sale' });
    }
  }

  // Regular database flow for non-demo users
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    // Initialize saleId to prevent undefined error
    let saleId = null;

    // Validate required fields (allow totalAmount = 0)
    const amountNum = Number(totalAmount);
    if (
      !saleDate ||
      !Array.isArray(items) ||
      items.length === 0 ||
      !paymentType ||
      !Number.isFinite(amountNum)
    ) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    }

    // Prepare allocation list using FEFO (earliest expiry first) when batchId not provided
    const referenceDate = istDateString(saleDate);
    const allocatedItems = [];
    const decorationItems = [];

    for (const item of items) {
      if (!item.productId || !item.quantity) {
        await connection.rollback();
        return res.status(400).json({ success: false, error: 'Invalid item data: productId and quantity are required' });
      }

      // Check if this is a decoration item
      const decoration = await getDecorationForSale(item.productId);
      if (decoration) {
        // Handle decoration item
        if (decoration.stock_quantity < Number(item.quantity)) {
          await connection.rollback();
          return res.status(400).json({ 
            success: false, 
            error: `Insufficient stock for decoration ${decoration.name}. Available: ${decoration.stock_quantity}, Requested: ${item.quantity}` 
          });
        }
        
        const unitPrice = Number(item.unitPrice);
        const totalPrice = Number(item.totalPrice ?? unitPrice * Number(item.quantity));
        if (!unitPrice || totalPrice <= 0) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: 'Invalid pricing for decoration item' });
        }
        
        decorationItems.push({
          decorationId: item.productId,
          quantity: Number(item.quantity),
          unitPrice,
          totalPrice,
          name: decoration.name
        });
        continue;
      }

      // Handle regular product items
      // If batchId provided, validate availability in that batch only
      if (item.batchId) {
        // For historical sales, skip stock validation since we're recording past sales
        if (!isHistorical) {
          const [batchRows] = await connection.execute(
            `SELECT id, quantity, expiry_date FROM stock_batches WHERE id = ? AND product_id = ? AND expiry_date > ?`,
            [item.batchId, item.productId, referenceDate]
          );
          if (!batchRows.length || Number(batchRows[0].quantity) < Number(item.quantity)) {
            await connection.rollback();
            return res.status(400).json({ 
              success: false, 
              error: `Insufficient stock for product ${item.name || item.productId} in selected batch. Available: ${batchRows[0]?.quantity || 0}, Requested: ${item.quantity}` 
            });
          }
        } else {
          // For historical sales, just verify the batch exists
          const [batchRows] = await connection.execute(
            `SELECT id, quantity, expiry_date FROM stock_batches WHERE id = ? AND product_id = ?`,
            [item.batchId, item.productId]
          );
          if (!batchRows.length) {
            await connection.rollback();
            return res.status(400).json({ 
              success: false, 
              error: `Batch ${item.batchId} not found for product ${item.name || item.productId}` 
            });
          }
        }
        const unitPrice = Number(item.unitPrice);
        const totalPrice = Number(item.totalPrice ?? unitPrice * Number(item.quantity));
        if (!unitPrice || totalPrice <= 0) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: 'Invalid pricing for item with specified batch' });
        }
        allocatedItems.push({
          productId: item.productId,
          batchId: item.batchId,
          quantity: Number(item.quantity),
          unitPrice,
          totalPrice,
          name: item.name || ''
        });
        continue;
      }

      // No batchId: allocate across batches by earliest expiry (FEFO)
      if (isHistorical) {
        // For historical sales, just find any batch for this product
        const [batches] = await connection.execute(
          `SELECT id, quantity, expiry_date 
           FROM stock_batches 
           WHERE product_id = ?
           ORDER BY expiry_date ASC, invoice_date ASC, id ASC
           LIMIT 1`,
          [item.productId]
        );
        
        if (!batches.length) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: `No stock found for product ${item.name || item.productId}` });
        }
        
        const batch = batches[0];
        const unitPrice = Number(item.unitPrice);
        const totalPrice = Number(item.totalPrice ?? unitPrice * Number(item.quantity));
        if (!unitPrice || totalPrice <= 0) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: 'Invalid pricing for item' });
        }
        allocatedItems.push({
          productId: item.productId,
          batchId: batch.id,
          quantity: Number(item.quantity),
          unitPrice,
          totalPrice,
          name: item.name || ''
        });
        continue;
      } else {
        // Regular sales - use FEFO allocation
        const [batches] = await connection.execute(
          `SELECT id, quantity, expiry_date 
           FROM stock_batches 
           WHERE product_id = ? AND quantity > 0 AND expiry_date > ?
           ORDER BY expiry_date ASC, invoice_date ASC, id ASC`,
          [item.productId, referenceDate]
        );

        let remaining = Number(item.quantity);
        if (!batches.length) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: `No unexpired stock available for product ${item.name || item.productId}` });
        }

        const unitPrice = Number(item.unitPrice);
        if (!unitPrice || unitPrice <= 0) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: 'unitPrice is required when batchId is not specified' });
        }

        for (const batch of batches) {
          if (remaining <= 0) break;
          const available = Number(batch.quantity);
          if (available <= 0) continue;
          const useQty = Math.min(available, remaining);
          allocatedItems.push({
            productId: item.productId,
            batchId: batch.id,
            quantity: useQty,
            unitPrice,
            totalPrice: Number((unitPrice * useQty).toFixed(2)),
            name: item.name || ''
          });
          remaining -= useQty;
        }

        if (remaining > 0) {
          await connection.rollback();
          return res.status(400).json({ success: false, error: `Insufficient unexpired stock for product ${item.name || item.productId}. Missing: ${remaining}` });
        }
      }

    // Create sale record with cost tracking - use MySQL compatible datetime format
    // For historical sales, use the provided saleDate; for regular sales, use current time
    let saleDateTime;
    if (isHistorical) {
      // Frontend sends ISO string, convert to MySQL datetime format (IST)
      saleDateTime = istDateTimeString(saleDate);
    } else {
      saleDateTime = istDateTimeString();
    }
    
    const [saleResult] = await connection.execute(
      `INSERT INTO sales (
        sale_date, 
        total_amount, 
        payment_type, 
        staff_id,
        product_mrp_total,
        decoration_mrp_total,
        product_cost_total,
        decoration_cost_total,
        total_cost,
        store_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        saleDateTime,
        totalAmount,
        paymentType,
        staffId,
        productMRPTotal,
        decorationMRPTotal,
        productCostTotal,
        decorationCostTotal,
        totalCost,
        storeId
      ]
    );
    
    console.log('Sale result:', saleResult);
    console.log('Sale result insertId:', saleResult.insertId);
    saleId = saleResult.insertId;
    console.log('Assigned saleId:', saleId);
    
    if (!saleId) {
      await connection.rollback();
      return res.status(500).json({ success: false, error: 'Failed to create sale record' });
    }

    // Add sale items for regular products and update stock
    for (const item of allocatedItems) {
      // Add sale item for regular product
      await connection.execute(
        'INSERT INTO sale_items (sale_id, item_id, batch_id, quantity, unit_price, total_price, name, item_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [saleId, item.productId, item.batchId, item.quantity, item.unitPrice, item.totalPrice, item.name || '', 'product']
      );
      
      // Only update stock for current sales, not historical sales
      if (!isHistorical) {
        await connection.execute(
          'UPDATE stock_batches SET quantity = quantity - ? WHERE id = ?',
          [item.quantity, item.batchId]
        );
      }
    }

    // Handle decoration items separately (no batch_id for decorations)
    for (const item of decorationItems) {
      // Add sale item for decoration
      await connection.execute(
        'INSERT INTO sale_items (sale_id, item_id, batch_id, quantity, unit_price, total_price, name, item_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [saleId, item.decorationId, null, item.quantity, item.unitPrice, item.totalPrice, item.name || '', 'decoration']
      );
      
      // Update decoration stock directly in the same transaction (only for current sales)
      if (!isHistorical) {
        await connection.execute(
          'UPDATE decorations SET stock_quantity = stock_quantity - ? WHERE id = ?',
          [item.quantity, item.decorationId]
        );
      }
    }

    // Handle returns adjustment for historical sales
    if (isHistorical) {
      for (const item of allocatedItems) {
        // Check if this item exists in returns for the same date
        const saleDate = istDateString(saleDateTime);
        const [returnRows] = await connection.execute(
          `SELECT id, quantity FROM returns 
           WHERE product_id = ? AND return_date = ? AND type IN ('GRM', 'GVN')
           ORDER BY id ASC`,
          [item.productId, saleDate]
        );

        if (returnRows.length > 0) {
          // Reduce the return quantity
          let remainingQuantity = item.quantity;
          for (const returnRow of returnRows) {
            if (remainingQuantity <= 0) break;
            
            const returnQuantity = Number(returnRow.quantity);
            const reduction = Math.min(remainingQuantity, returnQuantity);
            
            if (reduction >= returnQuantity) {
              // Remove the entire return record
              await connection.execute(
                'DELETE FROM returns WHERE id = ?',
                [returnRow.id]
              );
            } else {
              // Reduce the return quantity
              await connection.execute(
                'UPDATE returns SET quantity = quantity - ? WHERE id = ?',
                [reduction, returnRow.id]
              );
            }
            
            remainingQuantity -= reduction;
          }
        }
      }
    }
    }

    await connection.commit();
    res.json({ success: true });
  } catch (error) {
    console.log('Error occurred, saleId value:', saleId);
    console.log('Error details:', error);
    await connection.rollback();
    res.status(500).json({ success: false, error: error.message || 'Failed to record sale' });
  } finally {
    connection.release();
  }
};

// Get Sales Summary for a specific date - calculated from invoices and credit notes
const getSalesSummary = async (req, res) => {
  try {
    const { date } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      const filteredSales = demoSales.filter(sale => istDateString(sale.sale_date) === date);
      
      const totalTransactions = filteredSales.length;
      const totalSales = filteredSales.reduce((sum, sale) => sum + sale.total_amount, 0);
      const totalItems = filteredSales.reduce((sum, sale) => sum + sale.items.reduce((itemSum, item) => itemSum + item.quantity, 0), 0);
      const cashSales = filteredSales.filter(s => s.payment_type === 'cash').reduce((sum, s) => sum + s.total_amount, 0);
      const upiSales = filteredSales.filter(s => s.payment_type === 'upi').reduce((sum, s) => sum + s.total_amount, 0);

      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      return res.json({
        success: true,
        summary: {
          totalTransactions,
          totalItems,
          totalSales,
          cashSales,
          upiSales
        }
      });
    }

    // Fetch invoices for the date - filter by store_id
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    const [invoices] = await db.execute(
      `SELECT id, total_amount FROM invoices 
       WHERE DATE(invoice_date) = ? AND store_id = ?`,
      [date, storeId]
    );

    // Fetch credit notes with return date matching the invoice date - filter by store_id
    const [creditNotes] = await db.execute(
      `SELECT id, items FROM credit_notes 
       WHERE (DATE(return_date) = ? OR DATE(date) = ?) AND store_id = ?`,
      [date, date, storeId]
    );

    // Fetch all products to get categories and MRP (sale_price) - filter by store_id
    const [products] = await db.execute(
      `SELECT id, item_code, name, category, sale_price FROM products WHERE is_active = 1`,
      []
    );

    // Create a map of product name to product info (for category and MRP)
    const productMap = new Map();
    products.forEach(p => {
      productMap.set(p.name, {
        category: p.category,
        mrp: p.sale_price,
        item_code: p.item_code
      });
    });

    // Check if we have invoices
    if (invoices.length === 0) {
      return res.json({
        success: true,
        summary: {
          totalTransactions: 0,
          totalItems: 0,
          totalSales: 0,
          cashSales: 0,
          upiSales: 0
        },
        message: `Sales not Available for ${date}`,
        reason: 'Invoice not available'
      });
    }

    // Calculate total sales from invoices minus credit notes
    let totalSales = 0;
    let totalItems = 0;
    let totalTransactions = 0;

    // Parse credit note items into a map for easy lookup
    const creditNoteItemsMap = new Map();
    creditNotes.forEach(cn => {
      let items;
      try {
        items = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
        if (Array.isArray(items)) {
          items.forEach(item => {
            // Try multiple field names for matching
            const key = item.itemCode || item.description || item.item_name || item.name;
            if (key) {
              const existing = creditNoteItemsMap.get(key) || { quantity: 0 };
              creditNoteItemsMap.set(key, {
                quantity: existing.quantity + (item.quantity || 0),
                total: (existing.total || 0) + (item.total || 0)
              });
            }
          });
        }
      } catch (e) {
        console.warn(`Failed to parse credit note items for CN ${cn.id}:`, e);
      }
    });

    // Process each invoice
    for (const invoice of invoices) {
      // Fetch invoice items
      const [invoiceItems] = await db.execute(
        `SELECT item_name, qty, rate, total FROM invoice_items 
         WHERE invoice_id = ?`,
        [invoice.id]
      );

      let invoiceTotal = 0;
      let invoiceItemsSold = 0;

      // Calculate sold items (invoice items - credit note items)
      invoiceItems.forEach(item => {
        const key = item.item_name;
        const productInfo = productMap.get(key);
        
        // Skip items that don't exist in products or are in excluded categories
        if (!productInfo) {
          return;
        }
        
        if (productInfo.category === 'packing_material') {
          return;
        }
        
        // Try matching by name first, then by item_code
        let creditNoteItem = creditNoteItemsMap.get(key);
        if (!creditNoteItem && productInfo.item_code) {
          creditNoteItem = creditNoteItemsMap.get(productInfo.item_code);
        }
        
        const creditNoteQty = creditNoteItem ? creditNoteItem.quantity : 0;
        const soldQty = Math.max(0, item.qty - creditNoteQty);
        
        if (soldQty > 0) {
          // Compute MRP from invoice rate at time of sale (not current product MRP)
          // This ensures historical sales use the correct MRP for that time period
          const roundUpToNearest5 = (value) => {
            const remainder = value % 5;
            return remainder === 0 ? value : value + (5 - remainder);
          };
          
          const computeMrp = (invoicePrice) => {
            const increased = invoicePrice * 1.33; // +33%
            return roundUpToNearest5(Math.ceil(increased));
          };
          
          const mrp = computeMrp(item.rate);
          const soldTotal = mrp * soldQty;
          invoiceTotal += soldTotal;
          invoiceItemsSold += soldQty;
        }
      });

      if (invoiceItemsSold > 0) {
        totalSales += invoiceTotal;
        totalItems += invoiceItemsSold;
        totalTransactions += 1;
      }
    }

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      success: true,
      summary: {
        totalTransactions,
        totalItems,
        totalSales,
        cashSales: 0, // Not available from invoices
        upiSales: 0   // Not available from invoices
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch summary' });
  }
};

// Get Sales by Date with detailed breakdown - calculated from invoices and credit notes
const getSalesByDate = async (req, res) => {
  try {
    const { date } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    console.log(`🔍 getSalesByDate called with date: ${date}`);

    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      const filteredSales = demoSales.filter(sale => {
        const saleDate = istDateString(sale.sale_date);
        return saleDate === date;
      });
      
      // Transform demo sales to match the expected format with item codes and decoration details
      const transformedSales = filteredSales.map(sale => {
        const itemsWithDetails = sale.items.map(item => {
          if (item.item_type === 'decoration') {
            const decoration = demoData.decorations.find(d => d.id === item.item_id);
            return {
              ...item,
              item_code: decoration?.sku || null,
              hsn_code: null,
              decoration_sku: decoration?.sku || null,
              decoration_category: decoration?.category || null,
              is_decoration: true
            };
          } else {
            const product = demoData.products.find(p => p.id === item.item_id);
            return {
              ...item,
              item_code: product?.item_code || null,
              hsn_code: product?.hsn_code || null,
              decoration_sku: null,
              decoration_category: null,
              is_decoration: false
            };
          }
        });
        
        return {
          ...sale,
          items: itemsWithDetails
        };
      });
      
      const summary = {
        totalQuantity: transformedSales.reduce((sum, sale) => sum + sale.items.reduce((itemSum, item) => itemSum + item.quantity, 0), 0),
        totalValue: transformedSales.reduce((sum, sale) => sum + sale.total_amount, 0),
        totalTransactions: transformedSales.length
      };

      return res.json({ success: true, data: transformedSales, summary });
    }

    // Fetch invoices for the date - filter by store_id
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    const [invoices] = await db.execute(
      `SELECT id, invoice_number, invoice_date, total_amount FROM invoices 
       WHERE DATE(invoice_date) = ? AND store_id = ?`,
      [date, storeId]
    );

    // Fetch credit notes returned on/after this date - a credit note's deduction is
    // attributed to the ORIGINAL invoice date (return_date - shelf_life_days), which
    // can be this date even when the credit note itself is dated later.
    const [creditNotes] = await db.execute(
      `SELECT id, credit_note_number, date, return_date, items FROM credit_notes
       WHERE store_id = ? AND (DATE(COALESCE(return_date, date)) >= ? OR DATE(date) = ?)`,
      [storeId, date, date]
    );

    // Fetch all products to get categories, MRP (sale_price) and shelf life - filter by store_id
    const [products] = await db.execute(
      `SELECT id, item_code, name, category, sale_price, shelf_life_days FROM products WHERE is_active = 1`,
      []
    );

    // Create maps of product info by name and by item_code (for category, MRP, shelf life)
    const productMap = new Map();
    const productByCode = new Map();
    products.forEach(p => {
      const info = {
        category: p.category,
        mrp: p.sale_price,
        item_code: p.item_code,
        shelf_life_days: p.shelf_life_days
      };
      productMap.set(p.name, info);
      if (p.item_code) productByCode.set(p.item_code, info);
    });

    // Credit note dates are stored as UTC timestamps (18:30Z = midnight IST next day).
    // Convert to the business (IST) date. Item-level returnDate is already 'YYYY-MM-DD'.
    const toBusinessDate = (v) => istDateString(v) || (v ? v.toString().slice(0, 10) : null);

    const isValidDateStr = (s) =>
      /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(`${s}T00:00:00`));

    const addDays = (dateStr, days) => addDaysIST(dateStr, days);

    // Build credit note item entries, each attributed to its ORIGINAL invoice date:
    // originalDate = credit note return date - shelf life (products.shelf_life_days only;
    // item.sl in credit note JSON is a line number, not shelf life)
    // (falls back to the return date itself when shelf life is unknown)
    const creditNoteEntries = [];
    creditNotes.forEach(cn => {
      let cnItems;
      try {
        cnItems = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
      } catch (e) {
        return;
      }
      if (!Array.isArray(cnItems)) return;

      const cnReturnDate = toBusinessDate(cn.return_date || cn.date);

      cnItems.forEach(item => {
        const key = item.itemCode || item.description || item.item_name || item.name;
        if (!key) return;

        const productInfo = productMap.get(key) || productByCode.get(key)
          || productMap.get(item.description) || productByCode.get(item.description);
        // NOTE: item.sl is a line number, NOT shelf life - only products.shelf_life_days counts
        const productShelfLife = productInfo ? Number(productInfo.shelf_life_days) : NaN;
        const shelfLife = Number.isFinite(productShelfLife) && productShelfLife > 0 ? productShelfLife : NaN;

        const returnDate = isValidDateStr(item.returnDate)
          ? item.returnDate
          : (isValidDateStr(cnReturnDate) ? cnReturnDate : null);

        let originalDate = returnDate;
        if (Number.isFinite(shelfLife) && isValidDateStr(returnDate)) {
          try {
            originalDate = addDays(returnDate, -shelfLife);
          } catch (e) {
            originalDate = returnDate;
          }
        }
        if (!isValidDateStr(originalDate)) return;

        creditNoteEntries.push({
          key,
          itemName: item.description || item.name || item.item_name || key,
          originalDate,
          quantity: item.quantity || 0,
          rate: item.rate || 0,
          total: item.total || 0,
          matched: false
        });
      });
    });

    // Only entries whose original invoice date is THIS date affect this date's sales
    const relevantEntries = creditNoteEntries.filter(e => e.originalDate === date);
    console.log(`Credit note entries for original date ${date}: ${relevantEntries.length} (of ${creditNoteEntries.length} total)`);

    // Check if we have invoices
    if (invoices.length === 0) {
      return res.json({ 
        success: true, 
        data: [], 
        summary: {
          totalQuantity: 0, 
          totalValue: 0,
          totalTransactions: 0
        },
        message: `Sales not Available for ${date}`,
        reason: 'Invoice not available',
        crdrStatus: {
          available: relevantEntries.length > 0,
          extraItems: [],
          extraItemsTotalValue: 0,
          grossSales: 0,
          netSales: 0
        }
      });
    }

    // Calculate sales from invoices minus credit notes
    const salesData = [];
    let totalQuantity = 0;
    let totalValue = 0;

    // Credit note entries were already built above (creditNoteEntries / relevantEntries),
    // each attributed to its original invoice date (return_date - shelf_life_days)
    const crdrStatus = {
      available: relevantEntries.length > 0,
      extraItems: []
    };

    // Process each invoice
    for (const invoice of invoices) {
      // Fetch invoice items
      const [invoiceItems] = await db.execute(
        `SELECT item_name, qty, rate, total FROM invoice_items 
         WHERE invoice_id = ?`,
        [invoice.id]
      );

      const saleItems = [];
      let invoiceTotal = 0;

      // Calculate sold items (invoice items - credit note items)
      invoiceItems.forEach(item => {
        const key = item.item_name;
        const productInfo = productMap.get(key);
        
        console.log(`Invoice item: ${key}, qty: ${item.qty}`);
        
        // Skip items that don't exist in products or are in excluded categories
        if (!productInfo) {
          console.log(`Skipping item ${key}: not found in products`);
          return;
        }
        
        if (productInfo.category === 'packing_material') {
          console.log(`Skipping item ${key}: category is ${productInfo.category}`);
          return;
        }
        
        // Match credit note entries by name first, then by item_code.
        // Only entries whose original invoice date == this date are relevant.
        let matchingEntries = relevantEntries.filter(e => e.key === key);
        if (matchingEntries.length === 0 && productInfo.item_code) {
          matchingEntries = relevantEntries.filter(e => e.key === productInfo.item_code);
          console.log(`Trying item_code match for ${key}: ${productInfo.item_code}`);
        }

        const creditNoteQty = matchingEntries.reduce((sum, e) => sum + (Number(e.quantity) || 0), 0);
        const creditedQty = Math.min(creditNoteQty, Number(item.qty) || 0);
        console.log(`Credit note match for ${key}:`, matchingEntries.length ? `qty ${creditNoteQty}` : 'none');

        // Mark these credit note entries as matched
        if (creditNoteQty > 0) {
          matchingEntries.forEach(e => { e.matched = true; });
        }
        
        const soldQty = Math.max(0, item.qty - creditNoteQty);
        console.log(`Sold qty for ${key}: ${item.qty} - ${creditNoteQty} = ${soldQty}`);
        
        // Emit the item when it has sales OR a credit adjustment - fully-returned
        // items (soldQty = 0) must still show so the credit is visible
        if (soldQty > 0 || creditedQty > 0) {
          // Compute MRP - first try to use product's MRP from products table, fallback to *1.33
          const roundUpToNearest5 = (value) => {
            const remainder = value % 5;
            return remainder === 0 ? value : value + (5 - remainder);
          };

          const computeMrp = (invoicePrice, productMrp) => {
            // Use product MRP if available, otherwise calculate from invoice rate
            if (productMrp && productMrp > 0) {
              return productMrp;
            }
            const increased = invoicePrice * 1.33; // +33%
            return roundUpToNearest5(Math.ceil(increased));
          };

          const mrp = computeMrp(item.rate, productInfo.mrp);
          const soldTotal = mrp * soldQty;
          console.log(`Using MRP: ${mrp} (product MRP: ${productInfo.mrp}, invoice rate: ${item.rate})`);

          saleItems.push({
            id: item.item_name,
            product_id: null,
            batch_id: null,
            quantity: soldQty,
            unit_price: mrp,
            total_price: soldTotal,
            name: item.item_name,
            item_code: null,
            hsn_code: null,
            decoration_sku: null,
            decoration_category: null,
            is_decoration: false,
            creditedQty: creditedQty > 0 ? creditedQty : 0,
            invoicedQty: Number(item.qty) || 0
          });
          if (soldQty > 0) {
            invoiceTotal += soldTotal;
            totalQuantity += soldQty;
          }
        }
      });

      if (saleItems.length > 0) {
        salesData.push({
          id: invoice.id,
          sale_date: invoice.invoice_date,
          total_amount: invoiceTotal,
          payment_type: null, // Optional - can be added later
          items: saleItems
        });
        totalValue += invoiceTotal;
      }
    }

    // Find extra credit note items (not matched against any invoice)
    const roundUpToNearest5 = (value) => {
      const remainder = value % 5;
      return remainder === 0 ? value : value + (5 - remainder);
    };

    const computeMrp = (invoicePrice, productMrp) => {
      // Use product MRP if available, otherwise calculate from invoice rate
      if (productMrp && productMrp > 0) {
        return productMrp;
      }
      const increased = invoicePrice * 1.33; // +33%
      return roundUpToNearest5(Math.ceil(increased));
    };

    let extraItemsTotalValue = 0;
    relevantEntries.forEach((entry) => {
      if (!entry.matched) {
        // This credit note item was not matched against any invoice on its original date
        const productInfo = productMap.get(entry.key) || productByCode.get(entry.key);
        if (productInfo?.category === 'packing_material') return;
        const productMrp = productInfo ? productInfo.mrp : null;
        const mrp = computeMrp(entry.rate || 0, productMrp);
        const mrpValue = mrp * entry.quantity;
        extraItemsTotalValue += mrpValue;
        crdrStatus.extraItems.push({
          name: entry.itemName || entry.key,
          quantity: entry.quantity,
          mrpValue: mrpValue
        });
      }
    });

    // Deduct extra items value from total sales
    const netSales = totalValue - extraItemsTotalValue;

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    
    res.json({ 
      success: true, 
      data: salesData,
      summary: {
        totalQuantity, 
        totalValue: netSales,
        totalTransactions: salesData.length
      },
      crdrStatus: {
        available: crdrStatus.available,
        extraItems: crdrStatus.extraItems,
        extraItemsTotalValue: extraItemsTotalValue,
        grossSales: totalValue,
        netSales: netSales
      }
    });
  } catch (error) {
    console.error('Error in getSalesByDate:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch sales' });
  }
};

// Get Sales by Date Range
const getSalesByRange = async (req, res) => {
  try {
    const { startDate, endDate } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    // Validate date format
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      const demoProducts = getDemoData('products');
      
      const filteredSales = demoSales.filter(sale => {
        const saleDate = sale.sale_date.split('T')[0];
        return saleDate >= startDate && saleDate <= endDate;
      });
      
      const salesMap = new Map();
      filteredSales.forEach(sale => {
        if (!salesMap.has(sale.id)) {
          salesMap.set(sale.id, {
            sale_id: sale.id,
            sale_date: sale.sale_date,
            total_amount: sale.total_amount,
            payment_type: sale.payment_type,
            items: []
          });
        }
        sale.items.forEach(item => {
          const product = demoProducts.find(p => p.id === item.item_id);
          salesMap.get(sale.id).items.push({
            item_id: item.item_id,
            product_id: item.item_id,
            batch_id: item.batch_id,
            quantity: item.quantity,
            unit_price: item.unit_price,
            total_price: item.total_price,
            name: item.name,
            item_type: 'product',
            item_code: product?.item_code || 'DEMO',
            hsn_code: product?.hsn_code || '19059010'
          });
        });
      });
      
      return res.json({ 
        success: true, 
        data: Array.from(salesMap.values()),
        summary: {
          totalQuantity: filteredSales.reduce((sum, s) => sum + s.items.reduce((is, i) => is + i.quantity, 0), 0),
          totalValue: filteredSales.reduce((sum, s) => sum + s.total_amount, 0),
          totalTransactions: filteredSales.length
        }
      });
    }

    console.log(`[getSalesByRange] startDate: ${startDate}, endDate: ${endDate}, storeId: ${storeId}`);
    
    // Fetch invoices for the date range - filter by store_id
    const [invoices] = await db.execute(
      `SELECT id, invoice_number, invoice_date, total_amount FROM invoices 
         WHERE invoice_date BETWEEN ? AND ? AND store_id = ?`,
      [startDate, endDate, storeId]
    );
    console.log(`[getSalesByRange] Found ${invoices.length} invoices`);

    // Fetch credit notes with return date in the range - filter by store_id
    const [creditNotes] = await db.execute(
      `SELECT id, credit_note_number, date, return_date, items FROM credit_notes 
         WHERE (return_date BETWEEN ? AND ? OR date BETWEEN ? AND ?) AND store_id = ?`,
      [startDate, endDate, startDate, endDate, storeId]
    );
    console.log(`[getSalesByRange] Found ${creditNotes.length} credit notes`);

    // Fetch all products to get categories and MRP (sale_price) - filter by store_id
    const [products] = await db.execute(
      `SELECT id, item_code, name, category, sale_price FROM products WHERE is_active = 1`,
      []
    );

    // Create a map of product name to product info (for category and MRP)
    const productMap = new Map();
    const productByCode = new Map();
    products.forEach(p => {
      productMap.set(p.name, {
        category: p.category,
        mrp: p.sale_price,
        item_code: p.item_code
      });
      if (p.item_code) {
        productByCode.set(p.item_code, {
          category: p.category,
          mrp: p.sale_price,
          item_code: p.item_code,
          name: p.name
        });
      }
    });
    const isPackingMaterial = (product) => product?.category === 'packing_material';

    if (invoices.length === 0 && creditNotes.length === 0) {
      return res.json({ 
        success: true, 
        data: [],
        summary: {
          totalQuantity: 0,
          totalValue: 0,
          totalTransactions: 0
        }
      });
    }

    // Process invoices
    const salesMap = new Map();
    const rangeItemStats = new Map();
    
    for (const invoice of invoices) {
      const invoiceId = invoice.id;
      const invoiceDate = invoice.invoice_date;
      const invoiceNumber = invoice.invoice_number;
      const totalAmount = invoice.total_amount;
      
      // Fetch items for this invoice
      const [items] = await db.execute(
        `SELECT item_name, item_code, qty, rate, total 
         FROM invoice_items WHERE invoice_id = ?`,
        [invoiceId]
      );
      
      for (const item of items) {
        const product = productByCode.get(item.item_code) || productMap.get(item.item_name);
        if (isPackingMaterial(product)) continue;
        const productName = item.item_name;

        // Aggregate for range most-sold items
        const statKey = `${item.item_code || ''}|${productName}`;
        if (!rangeItemStats.has(statKey)) {
          rangeItemStats.set(statKey, {
            productName,
            itemCode: item.item_code || product?.item_code || '',
            totalQuantity: 0,
            totalRevenue: 0,
            invoiceIds: new Set(),
            category: product?.category || null
          });
        }
        const stat = rangeItemStats.get(statKey);
        stat.totalQuantity += Number(item.qty) || 0;
        stat.totalRevenue += Number(item.total) || 0;
        stat.invoiceIds.add(invoiceId);
        
        if (!salesMap.has(invoiceId)) {
          salesMap.set(invoiceId, {
            sale_id: invoiceId,
            sale_date: invoiceDate,
            total_amount: totalAmount,
            payment_type: 'invoice',
            items: []
          });
        }
        
        salesMap.get(invoiceId).items.push({
          item_name: item.item_name,
          item_code: item.item_code,
          qty: item.qty,
          rate: item.rate,
          total: item.total,
          name: productName,
          item_code: item.item_code,
          quantity: item.qty,
          unit_price: item.rate,
          total_price: item.total,
          hsn_code: product?.hsn_code || '',
          category: product?.category || null
        });
      }
    }

    // Process credit notes (returns)
    for (const creditNote of creditNotes) {
      const creditNoteId = creditNote.id;
      const creditNoteNumber = creditNote.credit_note_number;
      const returnDate = creditNote.return_date || creditNote.date;
      const items = typeof creditNote.items === 'string' ? JSON.parse(creditNote.items || '[]') : (creditNote.items || []);
      
      for (const item of items) {
        const product = productMap.get(item.description) || productByCode.get(item.itemCode || item.item_code);
        if (isPackingMaterial(product)) continue;
        
        if (!salesMap.has(creditNoteId)) {
          salesMap.set(creditNoteId, {
            sale_id: creditNoteId,
            sale_date: returnDate,
            total_amount: item.amount || 0,
            payment_type: 'credit_note',
            items: []
          });
        }
        
        salesMap.get(creditNoteId).items.push({
          item_id: creditNoteId,
          product_id: creditNoteId,
          batch_id: '',
          quantity: item.quantity,
          unit_price: item.rate || 0,
          total_price: item.amount || 0,
          name: item.description,
          item_type: 'return',
          item_code: product?.item_code || '',
          hsn_code: product?.hsn_code || '',
          category: product?.category || null
        });
      }
    }

    const salesData = Array.from(salesMap.values());
    const totalQuantity = salesData.reduce((sum, s) => sum + s.items.reduce((is, i) => is + (i.quantity || i.qty || 0), 0), 0);
    const totalValue = salesData.reduce((sum, s) => sum + s.total_amount, 0);

    const mostSoldItems = Array.from(rangeItemStats.values())
      .map(s => ({
        productName: s.productName,
        itemCode: s.itemCode,
        totalQuantity: s.totalQuantity,
        totalRevenue: s.totalRevenue,
        transactionCount: s.invoiceIds.size,
        category: s.category
      }))
      .sort((a, b) => b.totalQuantity - a.totalQuantity)
      .slice(0, 10);

    console.log(`[getSalesByRange] Returning ${salesData.length} sales records, totalQuantity: ${totalQuantity}, totalValue: ${totalValue}`);

    return res.json({ 
      success: true, 
      data: salesData,
      mostSoldItems,
      summary: {
        totalQuantity,
        totalValue,
        totalTransactions: salesData.length
      }
    });

  } catch (error) {
    console.error('Error fetching sales by range:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// Get Sales Summary Accurate by Date Range
const getSalesSummaryAccurateByRange = async (req, res) => {
  try {
    const { startDate, endDate } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    // Validate date format
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      
      const filteredSales = demoSales.filter(sale => {
        const saleDate = sale.sale_date.split('T')[0];
        return saleDate >= startDate && saleDate <= endDate;
      });
      
      return res.json({ 
        success: true, 
        data: {
          current: {
            totalTransactions: filteredSales.length,
            totalSales: filteredSales.reduce((sum, s) => sum + s.total_amount, 0)
          }
        }
      });
    }

    // Net sales from invoices: MRP (rate * 1.33 rounded to 5) minus credit notes
    const roundUpToNearest5 = (value) => {
      const remainder = value % 5;
      return remainder === 0 ? value : value + (5 - remainder);
    };
    const computeMrp = (invoicePrice) => roundUpToNearest5(Math.ceil(invoicePrice * 1.33));

    const [invoiceItems] = await db.execute(
      `SELECT ii.qty, ii.rate
       FROM invoices i
       JOIN invoice_items ii ON i.id = ii.invoice_id
       WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND i.store_id = ?
         AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)`,
      [startDate, endDate, storeId]
    );

    const [transRows] = await db.execute(
      `SELECT COUNT(DISTINCT i.id) as totalTransactions
       FROM invoices i
       WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND i.store_id = ?`,
      [startDate, endDate, storeId]
    );

    const [cnRows] = await db.execute(
      `SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
       FROM credit_notes
       WHERE DATE(date) BETWEEN ? AND ? AND store_id = ?`,
      [startDate, endDate, storeId]
    );

    let mrpTotal = 0;
    invoiceItems.forEach(item => {
      mrpTotal += computeMrp(Number(item.rate)) * Number(item.qty);
    });
    const totalSales = mrpTotal - Number(cnRows[0].totalCreditNotes);

    return res.json({ 
      success: true, 
      data: {
        current: {
          totalTransactions: Number(transRows[0].totalTransactions),
          totalSales
        }
      }
    });

  } catch (error) {
    console.error('Error fetching sales summary accurate by range:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// Helper function to get product name
async function getProductName(productId, storeId) {
  try {
    const [products] = await db.execute(
      'SELECT name FROM products WHERE id = ?',
      [productId]
    );
    return products[0]?.name || 'Unknown Product';
  } catch (error) {
    return 'Unknown Product';
  }
}

// Get Monthly Sales Data - calculated from invoices and credit notes
const getMonthlySales = async (req, res) => {
  try {
    const { month } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    // Handle "all" case for full year data
    if (month.includes('-all')) {
      const year = month.split('-')[0];
      if (!/^\d{4}$/.test(year)) {
        return res.status(400).json({ success: false, error: 'Invalid year format' });
      }
      
      // Return demo data if demo user
      if (req.isDemo) {
        const demoSales = getDemoData('sales');
        const demoProducts = getDemoData('products');
        
        const filteredSales = demoSales.filter(sale => {
          const saleYear = (istDateString(sale.sale_date) || '').slice(0, 4);
          return saleYear === year;
        });
        
        const salesMap = new Map();
        filteredSales.forEach(sale => {
          if (!salesMap.has(sale.id)) {
            salesMap.set(sale.id, {
              sale_id: sale.id,
              sale_date: sale.sale_date,
              total_amount: sale.total_amount,
              payment_type: sale.payment_type,
              items: []
            });
          }
          sale.items.forEach(item => {
            const product = demoProducts.find(p => p.id === item.item_id);
            salesMap.get(sale.id).items.push({
              item_id: item.item_id,
              product_id: item.item_id,
              batch_id: item.batch_id,
              quantity: item.quantity,
              unit_price: item.unit_price,
              total_price: item.total_price,
              name: item.name,
              item_type: 'product',
              item_code: product?.item_code || 'DEMO',
              hsn_code: product?.hsn_code || '19059010'
            });
          });
        });
        
        return res.json({ 
          success: true, 
          data: Array.from(salesMap.values()),
          summary: {
          totalQuantity: filteredSales.reduce((sum, s) => sum + s.items.reduce((is, i) => is + i.quantity, 0), 0),
          totalValue: filteredSales.reduce((sum, s) => sum + s.total_amount, 0),
          totalTransactions: filteredSales.length
        }
      });
      }

      // Fetch invoices for the entire year - filter by store_id
      const [invoices] = await db.execute(
        `SELECT id, invoice_number, invoice_date, total_amount FROM invoices 
         WHERE YEAR(invoice_date) = ? AND store_id = ?`,
        [year, storeId]
      );

      // Fetch credit notes with return date in the year - filter by store_id
      const [creditNotes] = await db.execute(
        `SELECT id, credit_note_number, date, return_date, items FROM credit_notes 
         WHERE (YEAR(return_date) = ? OR YEAR(date) = ?) AND store_id = ?`,
        [year, year, storeId]
      );

      // Fetch all products to get categories and MRP (sale_price) - filter by store_id
      const [products] = await db.execute(
        `SELECT id, item_code, name, category, sale_price FROM products WHERE is_active = 1`,
        []
      );

      // Create a map of product name to product info (for category and MRP)
      const productMap = new Map();
      products.forEach(p => {
        productMap.set(p.name, {
          category: p.category,
          mrp: p.sale_price,
          item_code: p.item_code
        });
      });

      if (invoices.length === 0) {
        return res.json({ 
          success: true, 
          data: [], 
          summary: {
            totalQuantity: 0, 
            totalValue: 0,
            totalTransactions: 0
          },
          message: `No invoices found for ${year}`
        });
      }

      // Parse credit note items into a map for easy lookup
      const creditNoteItemsMap = new Map();
      creditNotes.forEach(cn => {
        let items;
        try {
          items = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
          if (Array.isArray(items)) {
            items.forEach(item => {
              const key = item.itemCode || item.description;
              if (key) {
                const existing = creditNoteItemsMap.get(key) || { quantity: 0 };
                creditNoteItemsMap.set(key, {
                  quantity: existing.quantity + (item.quantity || 0),
                  total: (existing.total || 0) + (item.total || 0)
                });
              }
            });
          }
        } catch (e) {
          console.warn(`Failed to parse credit note items for CN ${cn.id}:`, e);
        }
      });

      // Calculate sales from invoices minus credit notes
      const salesData = [];
      let totalQuantity = 0;
      let totalValue = 0;

      // Process each invoice
      for (const invoice of invoices) {
        try {
          // Fetch invoice items
          const [invoiceItems] = await db.execute(
            `SELECT item_name, qty, rate, total FROM invoice_items 
             WHERE invoice_id = ?`,
            [invoice.id]
          );

          const saleItems = [];
          let invoiceTotal = 0;

          // Calculate sold items (invoice items - credit note items)
          invoiceItems.forEach(item => {
            const key = item.item_name;
            const productInfo = productMap.get(key);
            
            // Skip items that don't exist in products or are in excluded categories
            if (!productInfo) {
              console.log(`Skipping item ${key}: not found in products`);
              return;
            }

            const creditNoteItem = creditNoteItemsMap.get(key);
            const soldQuantity = Math.max(0, item.qty - (creditNoteItem?.quantity || 0));
            const soldTotal = Math.max(0, item.total - (creditNoteItem?.total || 0));

            if (soldQuantity > 0) {
              saleItems.push({
                item_id: item.item_name,
                product_id: item.item_name,
                batch_id: null,
                quantity: soldQuantity,
                unit_price: item.rate,
                total_price: soldTotal,
                name: item.item_name,
                item_type: 'product',
                item_code: productInfo.item_code,
                hsn_code: '19059010'
              });
              totalQuantity += soldQuantity;
              invoiceTotal += soldTotal;
            }
          });

          if (saleItems.length > 0) {
            salesData.push({
              sale_id: invoice.id,
              sale_date: invoice.invoice_date,
              total_amount: invoiceTotal,
              payment_type: 'cash',
              items: saleItems
            });
            totalValue += invoiceTotal;
          }
        } catch (e) {
          console.error(`Error processing invoice ${invoice.id}:`, e);
        }
      }

      res.json({ 
        success: true, 
        data: salesData,
        summary: {
          totalQuantity, 
          totalValue,
          totalTransactions: salesData.length
        }
      });
      return;
    }

    // Handle regular YYYY-MM format
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: 'Invalid month format. Use YYYY-MM' });
    }

    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      const demoProducts = getDemoData('products');
      
      const filteredSales = demoSales.filter(sale => {
        const saleMonth = istMonth(sale.sale_date);
        return saleMonth === month;
      });
      
      const salesMap = new Map();
      filteredSales.forEach(sale => {
        if (!salesMap.has(sale.id)) {
          salesMap.set(sale.id, {
            sale_id: sale.id,
            sale_date: sale.sale_date,
            total_amount: sale.total_amount,
            payment_type: sale.payment_type,
            items: []
          });
        }
        sale.items.forEach(item => {
          const product = demoProducts.find(p => p.id === item.item_id);
          salesMap.get(sale.id).items.push({
            item_id: item.item_id,
            product_id: item.item_id,
            batch_id: item.batch_id,
            quantity: item.quantity,
            unit_price: item.unit_price,
            total_price: item.total_price,
            name: item.name,
            item_type: 'product',
            item_code: product?.item_code || 'DEMO',
            hsn_code: product?.hsn_code || '19059010'
          });
        });
      });
      
      return res.json({ 
        success: true, 
        data: Array.from(salesMap.values()),
        summary: {
          totalQuantity: filteredSales.reduce((sum, s) => sum + s.items.reduce((is, i) => is + i.quantity, 0), 0),
          totalValue: filteredSales.reduce((sum, s) => sum + s.total_amount, 0),
          totalTransactions: filteredSales.length
        }
      });
    }

    // Fetch invoices for the month - filter by store_id
    const [invoices] = await db.execute(
      `SELECT id, invoice_number, invoice_date, total_amount FROM invoices 
       WHERE DATE_FORMAT(invoice_date, '%Y-%m') = ? AND store_id = ?`,
      [month, storeId]
    );

    // Fetch credit notes with return date in the month - filter by store_id
    const [creditNotes] = await db.execute(
      `SELECT id, credit_note_number, date, return_date, items FROM credit_notes 
       WHERE (DATE_FORMAT(return_date, '%Y-%m') = ? OR DATE_FORMAT(date, '%Y-%m') = ?) AND store_id = ?`,
      [month, month, storeId]
    );

    // Fetch all products to get categories and MRP (sale_price) - filter by store_id
    const [products] = await db.execute(
      `SELECT id, item_code, name, category, sale_price FROM products WHERE is_active = 1`,
      []
    );

    // Create a map of product name to product info (for category and MRP)
    const productMap = new Map();
    products.forEach(p => {
      productMap.set(p.name, {
        category: p.category,
        mrp: p.sale_price,
        item_code: p.item_code
      });
    });

    if (invoices.length === 0) {
      return res.json({ 
        success: true, 
        data: [], 
        summary: {
          totalQuantity: 0, 
          totalValue: 0,
          totalTransactions: 0
        },
        message: `No invoices found for ${month}`
      });
    }

    // Parse credit note items into a map for easy lookup
    const creditNoteItemsMap = new Map();
    creditNotes.forEach(cn => {
      let items;
      try {
        items = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
        if (Array.isArray(items)) {
          items.forEach(item => {
            const key = item.itemCode || item.description;
            if (key) {
              const existing = creditNoteItemsMap.get(key) || { quantity: 0 };
              creditNoteItemsMap.set(key, {
                quantity: existing.quantity + (item.quantity || 0),
                total: (existing.total || 0) + (item.total || 0)
              });
            }
          });
        }
      } catch (e) {
        console.warn(`Failed to parse credit note items for CN ${cn.id}:`, e);
      }
    });

    // Calculate sales from invoices minus credit notes
    const salesData = [];
    let totalQuantity = 0;
    let totalValue = 0;

    // Process each invoice
    for (const invoice of invoices) {
      try {
        // Fetch invoice items
        const [invoiceItems] = await db.execute(
          `SELECT item_name, qty, rate, total FROM invoice_items 
           WHERE invoice_id = ?`,
          [invoice.id]
        );

        const saleItems = [];
        let invoiceTotal = 0;

        // Calculate sold items (invoice items - credit note items)
        invoiceItems.forEach(item => {
          const key = item.item_name;
          const productInfo = productMap.get(key);
          
          // Skip items that don't exist in products or are in excluded categories
          if (!productInfo) {
            console.log(`Skipping item ${key}: not found in products`);
            return;
          }
          
          if (productInfo.category === 'packing_material') {
            console.log(`Skipping item ${key}: category is ${productInfo.category}`);
            return;
          }
          
          // Try matching by name first, then by item_code
          let creditNoteItem = creditNoteItemsMap.get(key);
          if (!creditNoteItem && productInfo.item_code) {
            creditNoteItem = creditNoteItemsMap.get(productInfo.item_code);
          }
          
          const creditNoteQty = creditNoteItem ? creditNoteItem.quantity : 0;
          const soldQty = Math.max(0, item.qty - creditNoteQty);
          
          if (soldQty > 0) {
            // Compute MRP from invoice rate at time of sale (not current product MRP)
            // This ensures historical sales use the correct MRP for that time period
            const roundUpToNearest5 = (value) => {
              const remainder = value % 5;
              return remainder === 0 ? value : value + (5 - remainder);
            };
            
            const computeMrp = (invoicePrice) => {
              const increased = invoicePrice * 1.33; // +33%
              return roundUpToNearest5(Math.ceil(increased));
            };
            
            const mrp = computeMrp(item.rate);
            const soldTotal = mrp * soldQty;
            
            saleItems.push({
              id: item.item_name,
              product_id: null,
              batch_id: null,
              quantity: soldQty,
              unit_price: mrp,
              total_price: soldTotal,
              name: item.item_name,
              item_code: null,
              hsn_code: null,
              decoration_sku: null,
              decoration_category: null,
              is_decoration: false
            });
            invoiceTotal += soldTotal;
            totalQuantity += soldQty;
          }
        });

        if (saleItems.length > 0) {
          salesData.push({
            id: invoice.id,
            sale_date: invoice.invoice_date,
            total_amount: invoiceTotal,
            payment_type: null,
            items: saleItems
          });
          totalValue += invoiceTotal;
        }
      } catch (error) {
        console.error(`Error processing invoice ${invoice.id}:`, error);
        // Continue with next invoice even if this one fails
      }
    }

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    
    res.json({ 
      success: true, 
      data: salesData,
      summary: {
        totalQuantity, 
        totalValue,
        totalTransactions: salesData.length
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch monthly sales' });
  }
};

// Get Monthly Sales Analytics with Last Month and Year Comparison
const getMonthlySalesAnalytics = async (req, res) => {
  try {
    const { month, year } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    // Handle "all" case for full year data
    if (month.includes('-all')) {
      const year = month.split('-')[0];
      if (!/^\d{4}$/.test(year)) {
        return res.status(400).json({ success: false, error: 'Invalid year format' });
      }
      
      // Return demo data if demo user
      if (req.isDemo) {
        const demoSales = getDemoData('sales');
        const filteredSales = demoSales.filter(sale => {
          const saleYear = (istDateString(sale.sale_date) || '').slice(0, 4);
          return saleYear === year;
        });
        
        const currentTotalTransactions = filteredSales.length;
        const currentTotalSales = filteredSales.reduce((sum, s) => sum + s.total_amount, 0);
        const currentTotalItems = filteredSales.reduce((sum, s) => sum + s.items.reduce((is, i) => is + i.quantity, 0), 0);

        const itemStats = new Map();
        filteredSales.forEach(sale => {
          (sale.items || []).forEach(item => {
            const key = item.name || item.item_code || 'Unknown';
            if (!itemStats.has(key)) {
              itemStats.set(key, {
                productName: item.name || key,
                itemCode: item.item_code || 'DEMO',
                totalQuantity: 0,
                totalRevenue: 0,
                transactionCount: 0,
                category: null
              });
            }
            const stat = itemStats.get(key);
            stat.totalQuantity += item.quantity || 0;
            stat.totalRevenue += item.total_price || 0;
            stat.transactionCount += 1;
          });
        });
        const mostSoldItems = Array.from(itemStats.values())
          .sort((a, b) => b.totalQuantity - a.totalQuantity)
          .slice(0, 10);

        return res.json({
          success: true,
          data: {
            current: {
              month: `${year}-all`,
              totalTransactions: currentTotalTransactions,
              totalSales: currentTotalSales,
              totalItems: currentTotalItems
            },
            previous: {
              month: `${parseInt(year) - 1}-all`,
              totalTransactions: Math.floor(currentTotalTransactions * 0.8),
              totalSales: Math.floor(currentTotalSales * 0.75),
              totalItems: Math.floor(currentTotalItems * 0.8)
            },
            lastMonth: {
              month: '',
              totalTransactions: 0,
              totalSales: 0,
              totalItems: 0
            },
            growth: {
              revenue: currentTotalSales > 0 ? 25 : 0,
              transactions: currentTotalTransactions > 0 ? 25 : 0,
              items: currentTotalItems > 0 ? 25 : 0
            },
            lastMonthGrowth: {
              revenue: 0,
              transactions: 0,
              items: 0
            },
            mostSoldItems
          }
        });
      }

      // Full-year analytics — same MRP-based net sales as the monthly path
      const roundUpToNearest5All = (value) => {
        const remainder = value % 5;
        return remainder === 0 ? value : value + (5 - remainder);
      };
      const computeMrpAll = (invoicePrice) => roundUpToNearest5All(Math.ceil(invoicePrice * 1.33));

      const [yearInvoiceItems] = await db.execute(`
        SELECT ii.qty, ii.rate
        FROM invoices i
        JOIN invoice_items ii ON i.id = ii.invoice_id
        WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
          AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
      `, [year, storeId]);

      const [prevYearInvoiceItems] = await db.execute(`
        SELECT ii.qty, ii.rate
        FROM invoices i
        JOIN invoice_items ii ON i.id = ii.invoice_id
        WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
          AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
      `, [parseInt(year) - 1, storeId]);

      const [yearCreditNotes] = await db.execute(`
        SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
        FROM credit_notes
        WHERE YEAR(date) = ? AND store_id = ?
      `, [year, storeId]);

      const [prevYearCreditNotes] = await db.execute(`
        SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
        FROM credit_notes
        WHERE YEAR(date) = ? AND store_id = ?
      `, [parseInt(year) - 1, storeId]);

      const [yearTransCount] = await db.execute(`
        SELECT COUNT(DISTINCT i.id) as totalTransactions
        FROM invoices i
        WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
      `, [year, storeId]);

      const [prevYearTransCount] = await db.execute(`
        SELECT COUNT(DISTINCT i.id) as totalTransactions
        FROM invoices i
        WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
      `, [parseInt(year) - 1, storeId]);

      const [mostSoldYearItems] = await db.execute(`
        SELECT 
          ii.item_name as productName,
          ii.item_code,
          SUM(ii.qty) as totalQuantity,
          SUM(ii.total) as totalRevenue,
          COUNT(DISTINCT i.id) as transactionCount,
          MAX(p.category) as category
        FROM invoices i
        JOIN invoice_items ii ON i.id = ii.invoice_id
        LEFT JOIN products p ON p.item_code = ii.item_code
        WHERE YEAR(i.invoice_date) = ? AND i.store_id = ?
          AND (p.category IS NULL OR p.category <> 'packing_material')
        GROUP BY ii.item_name, ii.item_code
        ORDER BY totalQuantity DESC
        LIMIT 10
      `, [year, storeId]);

      let yearMRPTotal = 0;
      let yearTotalItems = 0;
      yearInvoiceItems.forEach(item => {
        yearMRPTotal += computeMrpAll(item.rate) * item.qty;
        yearTotalItems += item.qty;
      });
      const yearNetSales = yearMRPTotal - Number(yearCreditNotes[0].totalCreditNotes);

      let prevYearMRPTotal = 0;
      let prevYearTotalItems = 0;
      prevYearInvoiceItems.forEach(item => {
        prevYearMRPTotal += computeMrpAll(item.rate) * item.qty;
        prevYearTotalItems += item.qty;
      });
      const prevYearNetSales = prevYearMRPTotal - Number(prevYearCreditNotes[0].totalCreditNotes);

      const yearTransactions = Number(yearTransCount[0].totalTransactions);
      const prevYearTransactions = Number(prevYearTransCount[0].totalTransactions);

      const revenueGrowthAll = prevYearNetSales > 0
        ? ((yearNetSales - prevYearNetSales) / prevYearNetSales) * 100
        : yearNetSales > 0 ? 100 : 0;
      const transactionGrowthAll = prevYearTransactions > 0
        ? ((yearTransactions - prevYearTransactions) / prevYearTransactions) * 100
        : yearTransactions > 0 ? 100 : 0;
      const itemsGrowthAll = prevYearTotalItems > 0
        ? ((yearTotalItems - prevYearTotalItems) / prevYearTotalItems) * 100
        : yearTotalItems > 0 ? 100 : 0;

      return res.json({
        success: true,
        data: {
          current: {
            month: `${year}-all`,
            totalTransactions: yearTransactions,
            totalSales: yearNetSales,
            totalItems: yearTotalItems
          },
          previous: {
            month: `${parseInt(year) - 1}-all`,
            totalTransactions: prevYearTransactions,
            totalSales: prevYearNetSales,
            totalItems: prevYearTotalItems
          },
          lastMonth: {
            month: '',
            totalTransactions: 0,
            totalSales: 0,
            totalItems: 0
          },
          growth: {
            revenue: Math.round(revenueGrowthAll * 100) / 100,
            transactions: Math.round(transactionGrowthAll * 100) / 100,
            items: Math.round(itemsGrowthAll * 100) / 100
          },
          lastMonthGrowth: {
            revenue: 0,
            transactions: 0,
            items: 0
          },
          mostSoldItems: mostSoldYearItems.map(item => ({
            productName: item.productName,
            itemCode: item.item_code,
            totalQuantity: Number(item.totalQuantity),
            totalRevenue: Number(item.totalRevenue),
            transactionCount: Number(item.transactionCount),
            category: item.category || null
          }))
        }
      });
    }
    
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: 'Invalid month format. Use YYYY-MM' });
    }
    
    // Return demo data if demo user
    if (req.isDemo) {
      const demoSales = getDemoData('sales');
      const demoProducts = getDemoData('products');
      
      const filteredSales = demoSales.filter(sale => {
        const saleMonth = istMonth(sale.sale_date);
        return saleMonth === month;
      });
      
      const currentTotalTransactions = filteredSales.length;
      const currentTotalSales = filteredSales.reduce((sum, s) => sum + s.total_amount, 0);
      const currentTotalItems = filteredSales.reduce((sum, s) => sum + s.items.reduce((is, i) => is + i.quantity, 0), 0);
      
      // Calculate previous year data (mock)
      const previousTotalTransactions = Math.floor(currentTotalTransactions * 0.8);
      const previousTotalSales = Math.floor(currentTotalSales * 0.75);
      const previousTotalItems = Math.floor(currentTotalItems * 0.8);
      
      // Calculate last month data (mock)
      const lastMonthTotalTransactions = Math.floor(currentTotalTransactions * 0.9);
      const lastMonthTotalSales = Math.floor(currentTotalSales * 0.85);
      const lastMonthTotalItems = Math.floor(currentTotalItems * 0.9);
      
      // Calculate growth percentages
      const revenueGrowth = previousTotalSales > 0 ? ((currentTotalSales - previousTotalSales) / previousTotalSales * 100).toFixed(1) : 0;
      const transactionsGrowth = previousTotalTransactions > 0 ? ((currentTotalTransactions - previousTotalTransactions) / previousTotalTransactions * 100).toFixed(1) : 0;
      const itemsGrowth = previousTotalItems > 0 ? ((currentTotalItems - previousTotalItems) / previousTotalItems * 100).toFixed(1) : 0;
      
      const lastMonthRevenueGrowth = lastMonthTotalSales > 0 ? ((currentTotalSales - lastMonthTotalSales) / lastMonthTotalSales * 100).toFixed(1) : 0;
      const lastMonthTransactionsGrowth = lastMonthTotalTransactions > 0 ? ((currentTotalTransactions - lastMonthTotalTransactions) / lastMonthTotalTransactions * 100).toFixed(1) : 0;
      const lastMonthItemsGrowth = lastMonthTotalItems > 0 ? ((currentTotalItems - lastMonthTotalItems) / lastMonthTotalItems * 100).toFixed(1) : 0;
      
      // Get most sold items
      const itemStats = new Map();
      filteredSales.forEach(sale => {
        sale.items.forEach(item => {
          if (!itemStats.has(item.name)) {
            itemStats.set(item.name, {
              productName: item.name,
              itemCode: item.item_code || 'DEMO',
              totalQuantity: 0,
              totalRevenue: 0,
              transactionCount: 0
            });
          }
          const stat = itemStats.get(item.name);
          stat.totalQuantity += item.quantity;
          stat.totalRevenue += item.total_price;
          stat.transactionCount += 1;
        });
      });
      
      const mostSoldItems = Array.from(itemStats.values())
        .sort((a, b) => b.totalQuantity - a.totalQuantity)
        .slice(0, 10);
      
      return res.json({
        success: true,
        data: {
          current: {
            month,
            totalTransactions: currentTotalTransactions,
            totalSales: currentTotalSales,
            totalItems: currentTotalItems
          },
          previous: {
            month: `${parseInt(month.split('-')[0]) - 1}-${month.split('-')[1]}`,
            totalTransactions: previousTotalTransactions,
            totalSales: previousTotalSales,
            totalItems: previousTotalItems
          },
          lastMonth: {
            month: lastMonthStr2 || month,
            totalTransactions: lastMonthTotalTransactions,
            totalSales: lastMonthTotalSales,
            totalItems: lastMonthTotalItems
          },
          growth: {
            revenue: parseFloat(revenueGrowth),
            transactions: parseFloat(transactionsGrowth),
            items: parseFloat(itemsGrowth)
          },
          lastMonthGrowth: {
            revenue: parseFloat(lastMonthRevenueGrowth),
            transactions: parseFloat(lastMonthTransactionsGrowth),
            items: parseFloat(lastMonthItemsGrowth)
          },
          mostSoldItems
        }
      });
    }
    
    // Default to previous year if year not provided
    const comparisonYear = year ? parseInt(year) : parseInt(istToday().slice(0, 4)) - 1;

    // Parse month correctly (month is in YYYY-MM format)
    const [currentYear, monthNum] = month.split('-');
    const currentDate = new Date(parseInt(currentYear), parseInt(monthNum) - 1, 1); // monthNum - 1 because JS months are 0-indexed
    
    // Create previous year month using the same month number as current
    const previousYearMonth = `${comparisonYear}-${monthNum}`;
    const previousYear = new Date(comparisonYear, parseInt(monthNum) - 1, 1);
    
    // Calculate last month properly - handle year rollover
    let lastMonthYear = currentDate.getFullYear();
    let lastMonthIndex = currentDate.getMonth() - 1;
    
    if (lastMonthIndex < 0) {
      lastMonthIndex = 11; // December
      lastMonthYear = lastMonthYear - 1;
    }
    
    const lastMonth = new Date(lastMonthYear, lastMonthIndex, 1);
    const lastMonthStr = `${lastMonthYear}-${String(lastMonthIndex + 1).padStart(2, '0')}`;
    
    // Debug: Let's also try a simpler approach
    const currentYear2 = parseInt(month.split('-')[0]);
    const currentMonthNum = parseInt(month.split('-')[1]);
    let lastMonthYear2 = currentYear2;
    let lastMonthNum2 = currentMonthNum - 1;
    
    if (lastMonthNum2 < 1) {
      lastMonthNum2 = 12;
      lastMonthYear2 = currentYear2 - 1;
    }
    
    const lastMonthStr2 = `${lastMonthYear2}-${lastMonthNum2.toString().padStart(2, '0')}`;
    
    // Get current month sales summary from invoices (not sales table) - filter by store_id
    // Get current month invoice items to calculate MRP-based sales
    const [currentInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [month, storeId]);

    // Calculate MRP from invoice rates (rate * 1.33 rounded to nearest 5)
    const roundUpToNearest5 = (value) => {
      const remainder = value % 5;
      return remainder === 0 ? value : value + (5 - remainder);
    };
    
    const computeMrp = (invoicePrice) => {
      const increased = invoicePrice * 1.33; // +33%
      return roundUpToNearest5(Math.ceil(increased));
    };

    let currentMRPTotal = 0;
    let currentCostTotal = 0;
    let currentTotalItems = 0;
    let currentTotalTransactions = 0;

    // Get transaction count - filter by store_id
    const [currentTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
    `, [month, storeId]);
    currentTotalTransactions = Number(currentTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items
    currentInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      const costTotal = item.total; // invoice total is at cost price
      
      currentMRPTotal += mrpTotal;
      currentCostTotal += costTotal;
      currentTotalItems += item.qty;
    });

    // Get credit notes total for current month - filter by store_id
    const [currentCreditNotes] = await db.execute(`
      SELECT 
        COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE_FORMAT(date, '%Y-%m') = ? AND store_id = ?
    `, [month, storeId]);

    // Calculate net sales (MRP total - credit notes)
    const currentNetSales = currentMRPTotal - Number(currentCreditNotes[0].totalCreditNotes);

    // Get previous year invoice items to calculate MRP-based sales - filter by store_id
    const [previousInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [previousYearMonth, storeId]);

    let previousMRPTotal = 0;
    let previousCostTotal = 0;
    let previousTotalItems = 0;
    let previousTotalTransactions = 0;

    // Get transaction count for previous year - filter by store_id
    const [previousTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
    `, [previousYearMonth, storeId]);
    previousTotalTransactions = Number(previousTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for previous year
    previousInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      const costTotal = item.total;
      
      previousMRPTotal += mrpTotal;
      previousCostTotal += costTotal;
      previousTotalItems += item.qty;
    });

    // Get credit notes total for previous year month - filter by store_id
    const [previousCreditNotes] = await db.execute(`
      SELECT 
        COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE_FORMAT(date, '%Y-%m') = ? AND store_id = ?
    `, [previousYearMonth, storeId]);

    // Calculate net sales for previous year (MRP total - credit notes)
    const previousNetSales = previousMRPTotal - Number(previousCreditNotes[0].totalCreditNotes);

    // Get last month invoice items to calculate MRP-based sales - filter by store_id
    const [lastMonthInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [lastMonthStr2, storeId]);

    let lastMonthMRPTotal = 0;
    let lastMonthCostTotal = 0;
    let lastMonthTotalItems = 0;
    let lastMonthTotalTransactions = 0;

    // Get transaction count for last month - filter by store_id
    const [lastMonthTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
    `, [lastMonthStr2, storeId]);
    lastMonthTotalTransactions = Number(lastMonthTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for last month
    lastMonthInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      const costTotal = item.total;
      
      lastMonthMRPTotal += mrpTotal;
      lastMonthCostTotal += costTotal;
      lastMonthTotalItems += item.qty;
    });

    // Get credit notes total for last month - filter by store_id
    const [lastMonthCreditNotes] = await db.execute(`
      SELECT 
        COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE_FORMAT(date, '%Y-%m') = ? AND store_id = ?
    `, [lastMonthStr2, storeId]);

    // Calculate net sales for last month (MRP total - credit notes)
    const lastMonthNetSales = lastMonthMRPTotal - Number(lastMonthCreditNotes[0].totalCreditNotes);

    // Previous month MTD — same number of days as the selected period
    // (current month -> days 1..today; past month -> full month vs full prev month)
    const [todayY, todayM, todayD] = istToday().split('-').map(Number);
    const isCurrentMonthView = month === `${todayY}-${String(todayM).padStart(2, '0')}`;
    const daysInSelectedMonth = new Date(parseInt(currentYear), parseInt(monthNum), 0).getDate();
    const periodDays = isCurrentMonthView ? Math.min(todayD, daysInSelectedMonth) : daysInSelectedMonth;
    const prevMonthDays = new Date(parseInt(lastMonthYear2), parseInt(lastMonthNum2), 0).getDate();
    const prevMtdEndDay = Math.min(periodDays, prevMonthDays);
    const prevMtdMonthStr = `${lastMonthYear2}-${lastMonthNum2.toString().padStart(2, '0')}`;
    const prevMtdStart = `${prevMtdMonthStr}-01`;
    const prevMtdEnd = `${prevMtdMonthStr}-${String(prevMtdEndDay).padStart(2, '0')}`;

    const [prevMtdInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
        AND DATE(i.invoice_date) BETWEEN ? AND ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [lastMonthStr2, storeId, prevMtdStart, prevMtdEnd]);

    const [prevMtdCreditNotes] = await db.execute(`
      SELECT 
        COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE_FORMAT(date, '%Y-%m') = ? AND store_id = ?
        AND DATE(date) BETWEEN ? AND ?
    `, [lastMonthStr2, storeId, prevMtdStart, prevMtdEnd]);

    let prevMtdMRPTotal = 0;
    prevMtdInvoiceItems.forEach(item => {
      prevMtdMRPTotal += computeMrp(item.rate) * item.qty;
    });
    const prevMonthMtdNetSales = prevMtdMRPTotal - Number(prevMtdCreditNotes[0].totalCreditNotes);
    
    // Debug: Check what months have data
    const [availableMonths] = await db.execute(`
      SELECT DISTINCT DATE_FORMAT(sale_date, '%Y-%m') as month
      FROM sales 
      ORDER BY month DESC
      LIMIT 12
    `);

    // Get most sold items for current month from invoices - filter by store_id
    const [mostSoldItems] = await db.execute(`
      SELECT 
        ii.item_name as productName,
        ii.item_code,
        SUM(ii.qty) as totalQuantity,
        SUM(ii.total) as totalRevenue,
        COUNT(DISTINCT i.id) as transactionCount,
        MAX(p.category) as category
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      LEFT JOIN products p ON p.item_code = ii.item_code
      WHERE DATE_FORMAT(i.invoice_date, '%Y-%m') = ? AND i.store_id = ?
        AND (p.category IS NULL OR p.category <> 'packing_material')
      GROUP BY ii.item_name, ii.item_code
      ORDER BY totalQuantity DESC
      LIMIT 10
    `, [month, storeId]);

    // Calculate growth percentages using net sales
    const revenueGrowth = previousNetSales > 0 
      ? ((currentNetSales - previousNetSales) / previousNetSales) * 100 
      : currentNetSales > 0 ? 100 : 0; // If previous is 0 but current has data, show 100% growth
    
    const transactionGrowth = previousTotalTransactions > 0 
      ? ((currentTotalTransactions - previousTotalTransactions) / previousTotalTransactions) * 100 
      : currentTotalTransactions > 0 ? 100 : 0;
    
    const itemsGrowth = previousTotalItems > 0 
      ? ((currentTotalItems - previousTotalItems) / previousTotalItems) * 100 
      : currentTotalItems > 0 ? 100 : 0;

    const lastMonthRevenueGrowth = lastMonthNetSales > 0 
      ? ((currentNetSales - lastMonthNetSales) / lastMonthNetSales) * 100 
      : currentNetSales > 0 ? 100 : 0;
    
    const lastMonthTransactionGrowth = lastMonthTotalTransactions > 0 
      ? ((currentTotalTransactions - lastMonthTotalTransactions) / lastMonthTotalTransactions) * 100 
      : currentTotalTransactions > 0 ? 100 : 0;
    
    const lastMonthItemsGrowth = lastMonthTotalItems > 0 
      ? ((currentTotalItems - lastMonthTotalItems) / lastMonthTotalItems) * 100 
      : currentTotalItems > 0 ? 100 : 0;

    res.json({
      success: true,
      data: {
        current: {
          month: month,
          totalTransactions: currentTotalTransactions,
          totalSales: currentNetSales,
          totalItems: currentTotalItems
        },
        previous: {
          month: previousYearMonth,
          totalTransactions: previousTotalTransactions,
          totalSales: previousNetSales,
          totalItems: previousTotalItems
        },
        lastMonth: {
          month: lastMonthStr2,
          totalTransactions: lastMonthTotalTransactions,
          totalSales: lastMonthNetSales,
          totalItems: lastMonthTotalItems
        },
        lastMonthMtd: {
          month: prevMtdMonthStr,
          endDate: prevMtdEnd,
          periodDays: periodDays,
          totalSales: prevMonthMtdNetSales
        },
        growth: {
          revenue: Math.round(revenueGrowth * 100) / 100,
          transactions: Math.round(transactionGrowth * 100) / 100,
          items: Math.round(itemsGrowth * 100) / 100
        },
        lastMonthGrowth: {
          revenue: Math.round(lastMonthRevenueGrowth * 100) / 100,
          transactions: Math.round(lastMonthTransactionGrowth * 100) / 100,
          items: Math.round(lastMonthItemsGrowth * 100) / 100
        },
        mostSoldItems: mostSoldItems.map(item => ({
          productName: item.productName,
          itemCode: item.item_code,
          totalQuantity: Number(item.totalQuantity),
          totalRevenue: Number(item.totalRevenue),
          transactionCount: Number(item.transactionCount),
          category: item.category || null
        }))
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch analytics' });
  }
};

// Get Previous Year Sales Comparison and Most Sold Items
const getSalesAnalytics = async (req, res) => {
  try {
    const { date } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    // 'YYYY-MM-DD' -> previous year's same date, computed on the string to stay timezone-safe
    const [py, pm, pd] = date.split('-').map(Number);
    const prevMonthDay = (pm === 2 && pd === 29) ? '02-28' : `${String(pm).padStart(2, '0')}-${String(pd).padStart(2, '0')}`;
    const previousYearStr = `${py - 1}-${prevMonthDay}`;

    // Get current year sales summary - filter by store_id
    const [currentSummary] = await db.execute(`
      SELECT 
        COUNT(DISTINCT s.id) as totalTransactions,
        COALESCE(SUM(s.total_amount), 0) as totalSales,
        COALESCE(SUM(si.quantity), 0) as totalItems
      FROM sales s
      LEFT JOIN sale_items si ON s.id = si.sale_id
      WHERE DATE(s.sale_date) = ? AND s.store_id = ?
    `, [date, storeId]);

    // Get previous year sales summary - filter by store_id
    const [previousSummary] = await db.execute(`
      SELECT 
        COUNT(DISTINCT s.id) as totalTransactions,
        COALESCE(SUM(s.total_amount), 0) as totalSales,
        COALESCE(SUM(si.quantity), 0) as totalItems
      FROM sales s
      LEFT JOIN sale_items si ON s.id = si.sale_id
      WHERE DATE(s.sale_date) = ? AND s.store_id = ?
    `, [previousYearStr, storeId]);

    // Get most sold items for current month - filter by store_id
    const currentMonth = date.slice(0, 7); // YYYY-MM format (date is validated YYYY-MM-DD)
    const [mostSoldItems] = await db.execute(`
      SELECT 
        si.name as productName,
        p.item_code,
        p.category,
        SUM(si.quantity) as totalQuantity,
        SUM(si.total_price) as totalRevenue,
        COUNT(DISTINCT s.id) as transactionCount
      FROM sales s
      JOIN sale_items si ON s.id = si.sale_id
      LEFT JOIN products p ON si.item_id = p.id AND si.item_type = 'product'
      WHERE DATE_FORMAT(s.sale_date, '%Y-%m') = ? AND s.store_id = ?
        AND (p.category IS NULL OR p.category <> 'packing_material')
      GROUP BY si.name, p.item_code, p.category
      ORDER BY totalQuantity DESC
      LIMIT 10
    `, [currentMonth, storeId]);

    // Calculate growth percentages
    const current = currentSummary[0];
    const previous = previousSummary[0];
    
    const revenueGrowth = previous.totalSales > 0 
      ? ((current.totalSales - previous.totalSales) / previous.totalSales) * 100 
      : 0;
    
    const transactionGrowth = previous.totalTransactions > 0 
      ? ((current.totalTransactions - previous.totalTransactions) / previous.totalTransactions) * 100 
      : 0;
    
    const itemsGrowth = previous.totalItems > 0 
      ? ((current.totalItems - previous.totalItems) / previous.totalItems) * 100 
      : 0;

    res.json({
      success: true,
      data: {
        current: {
          date: date,
          totalTransactions: Number(current.totalTransactions),
          totalSales: Number(current.totalSales),
          totalItems: Number(current.totalItems)
        },
        previous: {
          date: previousYearStr,
          totalTransactions: Number(previous.totalTransactions),
          totalSales: Number(previous.totalSales),
          totalItems: Number(previous.totalItems)
        },
        growth: {
          revenue: Math.round(revenueGrowth * 100) / 100,
          transactions: Math.round(transactionGrowth * 100) / 100,
          items: Math.round(itemsGrowth * 100) / 100
        },
        mostSoldItems: mostSoldItems.map(item => ({
          productName: item.productName,
          itemCode: item.item_code,
          totalQuantity: Number(item.totalQuantity),
          totalRevenue: Number(item.totalRevenue),
          transactionCount: Number(item.transactionCount),
          category: item.category || null
        }))
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch analytics' });
  }
};

// Get YTD and MTD Sales Comparison
const getYTDMTDComparison = async (req, res) => {
  try {
    const { year } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    const currentYear = year ? parseInt(year) : parseInt(istToday().slice(0, 4));
    const previousYear = currentYear - 1;
    
    // Use current date (IST) for YTD and MTD calculations
    const [istY, istM, istD] = istToday().split('-').map(Number);
    const currentMonth = istM; // 1-12
    const currentDay = istD;
    
    // YTD: January 1st of current year to today
    const ytdStartDate = `${currentYear}-01-01`;
    const ytdEndDate = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-${currentDay.toString().padStart(2, '0')}`;
    
    // MTD: First day of current month to today
    const mtdStartDate = `${currentYear}-${currentMonth.toString().padStart(2, '0')}-01`;
    const mtdEndDate = ytdEndDate;
    
    // Previous year YTD: Same period last year (Jan 1 to same day last year)
    const prevYtdStartDate = `${previousYear}-01-01`;
    const prevYtdEndDate = `${previousYear}-${currentMonth.toString().padStart(2, '0')}-${currentDay.toString().padStart(2, '0')}`;
    
    // Previous year MTD: Same month last year (same day of month last year)
    const prevMtdStartDate = `${previousYear}-${currentMonth.toString().padStart(2, '0')}-01`;
    const prevMtdEndDate = `${previousYear}-${currentMonth.toString().padStart(2, '0')}-${currentDay.toString().padStart(2, '0')}`;

    // YTD from invoices - calculate MRP-based sales - filter by store_id
    const [ytdInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [ytdStartDate, ytdEndDate, currentYear, storeId]);

    // Calculate MRP from invoice rates (rate * 1.33 rounded to nearest 5)
    const roundUpToNearest5 = (value) => {
      const remainder = value % 5;
      return remainder === 0 ? value : value + (5 - remainder);
    };
    
    const computeMrp = (invoicePrice) => {
      const increased = invoicePrice * 1.33; // +33%
      return roundUpToNearest5(Math.ceil(increased));
    };

    let ytdMRPTotal = 0;
    let ytdTotalTransactions = 0;
    let ytdTotalItems = 0;

    // Get transaction count for YTD - filter by store_id
    const [ytdTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
    `, [ytdStartDate, ytdEndDate, currentYear, storeId]);
    ytdTotalTransactions = Number(ytdTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for YTD
    ytdInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      ytdMRPTotal += mrpTotal;
      ytdTotalItems += item.qty;
    });
    
    // Get credit notes for YTD - filter by store_id
    const [creditNotesYTD] = await db.execute(`
      SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE(date) BETWEEN ? AND ? AND YEAR(date) = ? AND store_id = ?
    `, [ytdStartDate, ytdEndDate, currentYear, storeId]);
    
    const currentYTDNetSales = ytdMRPTotal - Number(creditNotesYTD[0].totalCreditNotes);
    
    // MTD - calculate MRP-based sales - filter by store_id
    const [mtdInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [mtdStartDate, mtdEndDate, currentYear, storeId]);

    let mtdMRPTotal = 0;
    let mtdTotalTransactions = 0;
    let mtdTotalItems = 0;

    // Get transaction count for MTD - filter by store_id
    const [mtdTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
    `, [mtdStartDate, mtdEndDate, currentYear, storeId]);
    mtdTotalTransactions = Number(mtdTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for MTD
    mtdInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      mtdMRPTotal += mrpTotal;
      mtdTotalItems += item.qty;
    });
    
    // Get credit notes for MTD - filter by store_id
    const [creditNotesMTD] = await db.execute(`
      SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE(date) BETWEEN ? AND ? AND YEAR(date) = ? AND store_id = ?
    `, [mtdStartDate, mtdEndDate, currentYear, storeId]);
    
    const currentMTDNetSales = mtdMRPTotal - Number(creditNotesMTD[0].totalCreditNotes);

    // Previous year YTD - calculate MRP-based sales - filter by store_id
    const [prevYtdInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [prevYtdStartDate, prevYtdEndDate, previousYear, storeId]);

    let prevYtdMRPTotal = 0;
    let prevYtdTotalTransactions = 0;
    let prevYtdTotalItems = 0;

    // Get transaction count for previous year YTD - filter by store_id
    const [prevYtdTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
    `, [prevYtdStartDate, prevYtdEndDate, previousYear, storeId]);
    prevYtdTotalTransactions = Number(prevYtdTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for previous year YTD
    prevYtdInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      prevYtdMRPTotal += mrpTotal;
      prevYtdTotalItems += item.qty;
    });
    
    // Get credit notes for previous year YTD - filter by store_id
    const [prevCreditNotesYTD] = await db.execute(`
      SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE(date) BETWEEN ? AND ? AND YEAR(date) = ? AND store_id = ?
    `, [prevYtdStartDate, prevYtdEndDate, previousYear, storeId]);
    
    const previousYTDNetSales = prevYtdMRPTotal - Number(prevCreditNotesYTD[0].totalCreditNotes);

    // Previous year MTD - calculate MRP-based sales - filter by store_id
    const [prevMtdInvoiceItems] = await db.execute(`
      SELECT 
        ii.qty,
        ii.rate,
        ii.total
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
    `, [prevMtdStartDate, prevMtdEndDate, previousYear, storeId]);

    let prevMtdMRPTotal = 0;
    let prevMtdTotalTransactions = 0;
    let prevMtdTotalItems = 0;

    // Get transaction count for previous year MTD - filter by store_id
    const [prevMtdTransCount] = await db.execute(`
      SELECT COUNT(DISTINCT i.id) as totalTransactions
      FROM invoices i
      WHERE DATE(i.invoice_date) BETWEEN ? AND ? AND YEAR(i.invoice_date) = ? AND i.store_id = ?
    `, [prevMtdStartDate, prevMtdEndDate, previousYear, storeId]);
    prevMtdTotalTransactions = Number(prevMtdTransCount[0].totalTransactions);

    // Calculate MRP totals from invoice items for previous year MTD
    prevMtdInvoiceItems.forEach(item => {
      const mrp = computeMrp(item.rate);
      const mrpTotal = mrp * item.qty;
      prevMtdMRPTotal += mrpTotal;
      prevMtdTotalItems += item.qty;
    });
    
    // Get credit notes for previous year MTD - filter by store_id
    const [creditNotesPrevMTD] = await db.execute(`
      SELECT COALESCE(SUM(gross_value), 0) as totalCreditNotes
      FROM credit_notes
      WHERE DATE(date) BETWEEN ? AND ? AND YEAR(date) = ? AND store_id = ?
    `, [prevMtdStartDate, prevMtdEndDate, previousYear, storeId]);
    
    const previousMTDNetSales = prevMtdMRPTotal - Number(creditNotesPrevMTD[0].totalCreditNotes);

    // Populate actual response with correct item totals and net sales (MRP-based)
    const fixedYtdCurrent = {
      totalTransactions: ytdTotalTransactions,
      totalSales: currentYTDNetSales,
      totalItems: ytdTotalItems,
      totalCost: 0,
    };
    const fixedMtdCurrent = {
      totalTransactions: mtdTotalTransactions,
      totalSales: currentMTDNetSales,
      totalItems: mtdTotalItems,
      totalCost: 0,
    };
    const fixedYtdPrevious = {
      totalTransactions: prevYtdTotalTransactions,
      totalSales: previousYTDNetSales,
      totalItems: prevYtdTotalItems,
      totalCost: 0,
    };
    const fixedMtdPrevious = {
      totalTransactions: prevMtdTotalTransactions,
      totalSales: previousMTDNetSales,
      totalItems: prevMtdTotalItems,
      totalCost: 0,
    };

    // Calculate growth percentages using net sales
    const ytdRevenueGrowth = previousYTDNetSales > 0 
      ? ((currentYTDNetSales - previousYTDNetSales) / previousYTDNetSales) * 100 
      : currentYTDNetSales > 0 ? 100 : 0;
    
    const ytdTransactionGrowth = prevYtdTotalTransactions > 0 
      ? ((ytdTotalTransactions - prevYtdTotalTransactions) / prevYtdTotalTransactions) * 100 
      : ytdTotalTransactions > 0 ? 100 : 0;
    
    const ytdItemsGrowth = prevYtdTotalItems > 0 
      ? ((ytdTotalItems - prevYtdTotalItems) / prevYtdTotalItems) * 100 
      : ytdTotalItems > 0 ? 100 : 0;

    const mtdRevenueGrowth = previousMTDNetSales > 0 
      ? ((currentMTDNetSales - previousMTDNetSales) / previousMTDNetSales) * 100 
      : currentMTDNetSales > 0 ? 100 : 0;
    
    const mtdTransactionGrowth = prevMtdTotalTransactions > 0 
      ? ((mtdTotalTransactions - prevMtdTotalTransactions) / prevMtdTotalTransactions) * 100 
      : mtdTotalTransactions > 0 ? 100 : 0;
    
    const mtdItemsGrowth = prevMtdTotalItems > 0 
      ? ((mtdTotalItems - prevMtdTotalItems) / prevMtdTotalItems) * 100 
      : mtdTotalItems > 0 ? 100 : 0;

    res.json({
      success: true,
      data: {
        currentYear,
        previousYear,
        ytd: {
          current: fixedYtdCurrent,
          previous: fixedYtdPrevious,
          growth: {
            revenue: Math.round(ytdRevenueGrowth * 100) / 100,
            transactions: Math.round(ytdTransactionGrowth * 100) / 100,
            items: Math.round(ytdItemsGrowth * 100) / 100
          }
        },
        mtd: {
          current: fixedMtdCurrent,
          previous: fixedMtdPrevious,
          growth: {
            revenue: Math.round(mtdRevenueGrowth * 100) / 100,
            transactions: Math.round(mtdTransactionGrowth * 100) / 100,
            items: Math.round(mtdItemsGrowth * 100) / 100
          }
        }
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch YTD MTD comparison' });
  }
};

// Get YTD/MTD net sales for the current year and previous 3 years (same-period comparison)
const getSalesYearComparison = async (req, res) => {
  try {
    const { year } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    const currentYear = year ? parseInt(year) : parseInt(istToday().slice(0, 4));
    if (!/^\d{4}$/.test(String(currentYear))) {
      return res.status(400).json({ success: false, error: 'Invalid year format' });
    }

    const [istY, istM, istD] = istToday().split('-').map(Number);
    const mm = String(istM).padStart(2, '0');
    const dd = String(istD).padStart(2, '0');

    // Same-period end date for each year (clamps Feb 29 -> Feb 28 on non-leap years)
    const periodEndFor = (y) => {
      const candidate = `${y}-${mm}-${dd}`;
      const dt = new Date(`${candidate}T00:00:00Z`);
      if (dt.toISOString().slice(0, 10) !== candidate) {
        const lastDay = new Date(Date.UTC(y, istM, 0)).getUTCDate();
        return `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;
      }
      return candidate;
    };

    const years = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3];
    const minYear = years[years.length - 1];

    const roundUpToNearest5 = (value) => {
      const remainder = value % 5;
      return remainder === 0 ? value : value + (5 - remainder);
    };
    const computeMrp = (invoicePrice) => roundUpToNearest5(Math.ceil(invoicePrice * 1.33));

    const [items] = await db.execute(`
      SELECT YEAR(DATE(i.invoice_date)) AS y, DATE_FORMAT(i.invoice_date, '%Y-%m-%d') AS d, ii.qty, ii.rate
      FROM invoices i
      JOIN invoice_items ii ON i.id = ii.invoice_id
      WHERE i.store_id = ?
        AND ii.item_code NOT IN (SELECT item_code FROM products WHERE category = 'packing_material' AND item_code IS NOT NULL)
        AND DATE(i.invoice_date) >= ? AND DATE(i.invoice_date) <= ?
    `, [storeId, `${minYear}-01-01`, `${currentYear}-${mm}-${dd}`]);

    const [creditNotes] = await db.execute(`
      SELECT YEAR(DATE(date)) AS y, DATE_FORMAT(date, '%Y-%m-%d') AS d, gross_value
      FROM credit_notes
      WHERE store_id = ? AND DATE(date) >= ? AND DATE(date) <= ?
    `, [storeId, `${minYear}-01-01`, `${currentYear}-12-31`]);

    const result = years.map(y => {
      const end = periodEndFor(y);
      const mtdStart = `${y}-${mm}-01`;
      let ytdMrp = 0;
      let mtdMrp = 0;
      for (const it of items) {
        if (Number(it.y) !== y) continue;
        const d = String(it.d).slice(0, 10);
        if (d > end) continue;
        const mrpTotal = computeMrp(Number(it.rate)) * Number(it.qty);
        ytdMrp += mrpTotal;
        if (d >= mtdStart) mtdMrp += mrpTotal;
      }
      let ytdCn = 0;
      let mtdCn = 0;
      for (const cn of creditNotes) {
        if (Number(cn.y) !== y) continue;
        const d = String(cn.d).slice(0, 10);
        if (d > end) continue;
        const v = Number(cn.gross_value) || 0;
        ytdCn += v;
        if (d >= mtdStart) mtdCn += v;
      }
      return {
        year: y,
        ytd: Math.round((ytdMrp - ytdCn) * 100) / 100,
        mtd: Math.round((mtdMrp - mtdCn) * 100) / 100
      };
    });

    res.json({
      success: true,
      data: {
        currentYear,
        periodEnd: `${mm}-${dd}`,
        years: result
      }
    });

  } catch (error) {
    console.error('Error fetching sales year comparison:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// Routes
router.post('/', recordSale);
router.get('/summary/:date', getSalesSummary);
router.get('/analytics/:date', getSalesAnalytics);
router.get('/monthly/:month', getMonthlySales);
router.get('/analytics/monthly/:month/:year', getMonthlySalesAnalytics);
router.get('/ytd-mtd/:year', getYTDMTDComparison);
router.get('/summary-accurate/:month', async (req, res) => {
  try {
    const { month } = req.params; // YYYY-MM
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ success: false, error: 'Invalid month format' });
    }
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    const [rows] = await db.execute(
      `SELECT COUNT(*) as totalTransactions, COALESCE(SUM(total_amount), 0) as totalSales FROM sales WHERE YEAR(sale_date) = ? AND MONTH(sale_date) = ? AND store_id = ?`,
      [month.slice(0, 4), month.slice(5, 7), storeId]
    );
    res.json({ success: true, ...rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
router.get('/:date', getSalesByDate);

module.exports = { router, recordSale, getSalesSummary, getSalesByDate, getSalesAnalytics, getMonthlySales, getMonthlySalesAnalytics, getYTDMTDComparison, getSalesYearComparison, getSalesByRange, getSalesSummaryAccurateByRange };
