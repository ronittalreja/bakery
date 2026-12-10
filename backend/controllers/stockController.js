const StockBatch = require('../models/StockBatch');
const db = require('../config/database');
const { demoData } = require('../middleware/demoMode');
const { istDateString, istToday, addDays: addDaysIST } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');

const isAdminUser = (req) => ['super_admin', 'admin'].includes(req.user?.mappedRole || req.user?.role);
const userStoreId = (req) => req.store_id || req.user?.store_id;

const getStock = async (req, res) => {
  try {
    const { date, store_id: queryStoreId } = req.query;
    // Only admins may view another store's data via ?store_id=
    const isAdmin = ['super_admin', 'admin'].includes(req.user?.mappedRole || req.user?.role);
    const storeId = (isAdmin && queryStoreId) ? queryStoreId : (req.store_id || req.user?.store_id);
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store ID is required' });
    }
    const targetDate = date ? istDateString(date) : istToday();

    // Return demo data if demo user
    if (req.isDemo) {
      const demoStock = demoData.stockBatches.map(batch => {
        const product = demoData.products.find(p => p.id === batch.product_id);
        return {
          id: batch.product_id,
          product_id: batch.product_id,
          quantity: batch.quantity,
          expiry_date: batch.expiry_date,
          invoice_date: batch.invoice_date,
          invoice_reference: batch.invoice_reference,
          item_code: product?.item_code || 'DEMO',
          name: product?.name || 'Demo Product',
          hsn_code: product?.hsn_code || '19059010',
          invoice_price: product?.invoice_price || 0,
          sale_price: product?.sale_price || 0,
          grm_value: product?.grm_value || 0,
          image_url: product?.image_url || '/placeholder.svg',
          batchId: String(batch.id)
        };
      }).filter(item => item.quantity > 0);

      return res.json({
        success: true,
        data: demoStock
      });
    }

    const query = `
      SELECT 
        sb.id,
        sb.product_id,
        sb.quantity,
        sb.expiry_date,
        sb.invoice_date,
        sb.invoice_reference,
        p.item_code,
        p.name,
        p.hsn_code,
        p.invoice_price,
        p.sale_price,
        p.grm_value,
        p.image_url,
        sb.quantity AS available_quantity
      FROM stock_batches sb
      JOIN products p ON sb.product_id = p.id
      WHERE sb.invoice_date <= ? AND p.is_active = 1 AND sb.store_id = ?
      HAVING available_quantity > 0
      ORDER BY p.name
    `;

    const params = [targetDate, storeId];
    
    const [rows] = await db.execute(query, params);

    res.json({
      success: true,
      data: rows.map(row => ({
        id: row.id,
        product_id: row.product_id,
        quantity: Number(row.available_quantity),
        expiry_date: row.expiry_date,
        invoice_date: row.invoice_date,
        invoice_reference: row.invoice_reference,
        item_code: row.item_code,
        name: row.name,
        hsn_code: row.hsn_code || '',
        invoice_price: Number(row.invoice_price),
        sale_price: Number(row.sale_price),
        grm_value: Number(row.grm_value || 0),
        image_url: row.image_url || '/placeholder.svg'
      }))
    });
  } catch (error) {
    console.error('Error in getStock:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};


const updateStockQuantity = async (req, res) => {
  try {
    const { batchId, quantity, expiryDate, reason } = req.body;
    
    if (!batchId || quantity === undefined || quantity < 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'Batch ID and valid quantity (>= 0) are required' 
      });
    }

    // Check if batch exists
    const [batch] = await db.execute('SELECT * FROM stock_batches WHERE id = ?', [batchId]);
    if (batch.length === 0) {
      return res.status(404).json({ success: false, error: 'Stock batch not found' });
    }
    if (!isAdminUser(req) && Number(batch[0].store_id) !== Number(userStoreId(req))) {
      return res.status(403).json({ success: false, error: 'Access denied: batch belongs to another store' });
    }

    // Prepare update fields
    const updateFields = ['quantity = ?'];
    const updateValues = [quantity];
    
    // Add expiry date update if provided
    if (expiryDate) {
      updateFields.push('expiry_date = ?');
      // Convert datetime string to date format (YYYY-MM-DD)
      const formattedDate = istDateString(expiryDate);
      updateValues.push(formattedDate);
    }
    
    updateValues.push(batchId);

    // Update quantity and optionally expiry date
    const [updateResult] = await db.execute(
      `UPDATE stock_batches SET ${updateFields.join(', ')} WHERE id = ?`, 
      updateValues
    );

    // Check if update actually happened
    if (updateResult.affectedRows === 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'No changes made to stock batch' 
      });
    }

    // Verify the update by fetching the updated batch
    const [updatedBatch] = await db.execute('SELECT * FROM stock_batches WHERE id = ?', [batchId]);

    res.json({ 
      success: true, 
      message: 'Stock updated successfully',
      data: {
        batchId,
        oldQuantity: batch[0].quantity,
        newQuantity: updatedBatch[0].quantity,
        oldExpiryDate: batch[0].expiry_date,
        newExpiryDate: updatedBatch[0].expiry_date,
        changesApplied: {
          quantityChanged: batch[0].quantity !== updatedBatch[0].quantity,
          expiryChanged: expiryDate ? batch[0].expiry_date !== updatedBatch[0].expiry_date : false
        }
      }
    });
  } catch (error) {
    console.error('Update stock error:', error);
    res.status(500).json({ success: false, error: 'Failed to update stock: ' + error.message });
  }
};

// Get low stock alerts
const getLowStockAlerts = async (req, res) => {
  try {
    const { threshold = 10 } = req.query;
    const isAdmin = ['super_admin', 'admin'].includes(req.user?.mappedRole || req.user?.role);
    const storeId = (isAdmin && req.query.store_id) ? req.query.store_id : (req.store_id || req.user?.store_id);
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store ID is required' });
    }

    const query = `
      SELECT
        sb.id,
        sb.product_id,
        p.name,
        p.item_code,
        SUM(sb.quantity) AS total_available
      FROM stock_batches sb
      JOIN products p ON sb.product_id = p.id
      WHERE p.is_active = 1 AND sb.expiry_date > CURDATE() AND sb.store_id = ?
      GROUP BY sb.product_id, p.name, p.item_code
      HAVING total_available <= ? AND total_available > 0
      ORDER BY total_available ASC
    `;

    const [rows] = await db.execute(query, [storeId, threshold]);
    
    res.json({
      success: true,
      alerts: rows.map(row => ({
        product_id: row.product_id,
        name: row.name,
        item_code: row.item_code,
        available_quantity: Number(row.total_available),
        threshold: Number(threshold)
      }))
    });
  } catch (error) {
    console.error('Get low stock alerts error:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch low stock alerts: ' + error.message });
  }
};

const addStockBatch = async (req, res) => {
  try {
    // Admins may add stock on behalf of another store via body.store_id
    const storeId = resolveStoreId(req, req.body?.store_id) || req.store_id || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store ID is required' });
    }
    const { productId, quantity, invoiceDate, invoiceReference } = req.body;
    
    if (!productId || !quantity || !invoiceDate) {
      return res.status(400).json({ 
        success: false, 
        error: 'Product ID, quantity, and invoice date are required' 
      });
    }

    if (quantity <= 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'Quantity must be greater than 0' 
      });
    }

    // Get product details to calculate expiry date
    const [product] = await db.execute('SELECT * FROM products WHERE id = ?', [productId]);
    if (product.length === 0) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }

    const productData = product[0];
    let expiryDate = null;

    // Calculate expiry date based on shelf life
    if (productData.shelf_life_days && productData.shelf_life_days > 0) {
      const invoiceDateStr = istDateString(invoiceDate);
      expiryDate = invoiceDateStr ? addDaysIST(invoiceDateStr, productData.shelf_life_days) : null;
    }

    // Create stock batch
    const batchId = await StockBatch.create({
      productId,
      quantity,
      expiryDate,
      invoiceDate,
      invoiceReference: invoiceReference || null,
      store_id: storeId
    });

    res.json({ 
      success: true, 
      message: 'Stock batch added successfully',
      data: { batchId }
    });
  } catch (error) {
    console.error('Add stock batch error:', error);
    res.status(500).json({ success: false, error: 'Failed to add stock batch: ' + error.message });
  }
};

const deleteStockBatch = async (req, res) => {
  try {
    const { batchId } = req.params;
    
    if (!batchId) {
      return res.status(400).json({ 
        success: false, 
        error: 'Batch ID is required' 
      });
    }

    // Check if batch exists
    const [batch] = await db.execute('SELECT * FROM stock_batches WHERE id = ?', [batchId]);
    if (batch.length === 0) {
      return res.status(404).json({ success: false, error: 'Stock batch not found' });
    }
    if (!isAdminUser(req) && Number(batch[0].store_id) !== Number(userStoreId(req))) {
      return res.status(403).json({ success: false, error: 'Access denied: batch belongs to another store' });
    }

    // Check if batch has any sales or returns
    const [sales] = await db.execute(
      'SELECT COUNT(*) as count FROM sale_items WHERE batch_id = ?', 
      [batchId]
    );
    const [returns] = await db.execute(
      'SELECT COUNT(*) as count FROM returns WHERE batch_id = ?', 
      [batchId]
    );

    if (sales[0].count > 0 || returns[0].count > 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'Cannot delete batch with existing sales or returns. Use stock adjustment instead.' 
      });
    }

    // Delete the batch
    await db.execute('DELETE FROM stock_batches WHERE id = ?', [batchId]);

    res.json({ 
      success: true, 
      message: 'Stock batch deleted successfully'
    });
  } catch (error) {
    console.error('Delete stock batch error:', error);
    res.status(500).json({ success: false, error: 'Failed to delete stock batch: ' + error.message });
  }
};

module.exports = { 
  getStock, 
  updateStockQuantity, 
  getLowStockAlerts,
  addStockBatch,
  deleteStockBatch
};
