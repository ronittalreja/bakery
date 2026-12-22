const db = require('../config/database');
const { resolveStoreId } = require('../utils/storeScope');
const { istDateTimeString } = require('../utils/businessDates');

// sale_date must be stored as IST wall-clock ('YYYY-MM-DD HH:mm:ss') so that
// DATE(sale_date) matches the business date on the Sales Timeline page.
const normalizeSaleDate = (input) => istDateTimeString(input) || istDateTimeString();

const PAYMENT_TYPES = ['cash', 'online', 'zomato', 'swiggy'];
const CUSTOMER_TYPES = ['walk-in', 'delivery'];

// ---------- Products ----------

const getProducts = async (req, res) => {
  try {
    const storeId = resolveStoreId(req, req.query.store_id);
    if (!storeId) return res.status(400).json({ error: 'store_id required' });

    const [products] = await db.execute(
      `SELECT p.id, p.name, p.cost, p.mrp, p.stock_qty, p.image_url, p.is_active,
              p.created_at, p.updated_at
       FROM extra_products p
       WHERE p.store_id = ? AND p.is_active = 1
       ORDER BY p.name ASC`,
      [storeId]
    );

    // Last stock batch per product (date + qty added)
    const ids = products.map(p => p.id);
    let lastStock = {};
    if (ids.length) {
      const [rows] = await db.execute(
        `SELECT s.product_id, s.stock_date, s.quantity
         FROM extra_product_stock s
         INNER JOIN (
           SELECT product_id, MAX(stock_date) AS max_date, MAX(id) AS max_id
           FROM extra_product_stock
           WHERE store_id = ? AND product_id IN (${ids.map(() => '?').join(',')})
           GROUP BY product_id
         ) latest ON s.id = latest.max_id`,
        [storeId, ...ids]
      );
      rows.forEach(r => { lastStock[r.product_id] = { date: r.stock_date, quantity: r.quantity }; });
    }

    res.json({
      success: true,
      products: products.map(p => ({
        ...p,
        last_stock_date: lastStock[p.id]?.date || null,
        last_stock_qty: lastStock[p.id]?.quantity || 0,
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createProduct = async (req, res) => {
  try {
    const { name, cost, mrp, image_url } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ error: 'store_id required' });
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });
    if (mrp == null || isNaN(Number(mrp))) return res.status(400).json({ error: 'MRP is required' });

    // Guard against duplicate products (double-submit / double-click)
    const [existing] = await db.execute(
      'SELECT id FROM extra_products WHERE store_id = ? AND is_active = 1 AND LOWER(name) = LOWER(?) LIMIT 1',
      [storeId, String(name).trim()]
    );
    if (existing.length) {
      return res.status(409).json({ error: 'A product with this name already exists' });
    }

    const [result] = await db.execute(
      `INSERT INTO extra_products (store_id, name, cost, mrp, image_url)
       VALUES (?, ?, ?, ?, ?)`,
      [storeId, String(name).trim(), Number(cost) || 0, Number(mrp), image_url || null]
    );

    const [rows] = await db.execute('SELECT * FROM extra_products WHERE id = ?', [result.insertId]);
    res.json({ success: true, product: rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, cost, mrp, stock_qty, image_url } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;

    const fields = [];
    const params = [];
    if (name !== undefined) { fields.push('name = ?'); params.push(String(name).trim()); }
    if (cost !== undefined) { fields.push('cost = ?'); params.push(Number(cost) || 0); }
    if (mrp !== undefined) { fields.push('mrp = ?'); params.push(Number(mrp) || 0); }
    if (image_url !== undefined) { fields.push('image_url = ?'); params.push(image_url || null); }
    if (stock_qty !== undefined) { fields.push('stock_qty = ?'); params.push(Math.max(0, parseInt(stock_qty) || 0)); }
    if (!fields.length) return res.status(400).json({ error: 'Nothing to update' });

    params.push(id, storeId);
    const [result] = await db.execute(
      `UPDATE extra_products SET ${fields.join(', ')} WHERE id = ? AND store_id = ? AND is_active = 1`,
      params
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Product not found' });

    const [rows] = await db.execute('SELECT * FROM extra_products WHERE id = ?', [id]);
    res.json({ success: true, product: rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const [result] = await db.execute(
      'UPDATE extra_products SET is_active = 0 WHERE id = ? AND store_id = ?',
      [id, storeId]
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Product not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// ---------- Stock additions ----------

const addStock = async (req, res) => {
  try {
    const { stock_date, items, note } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ error: 'store_id required' });
    if (!stock_date || !/^\d{4}-\d{2}-\d{2}$/.test(stock_date)) {
      return res.status(400).json({ error: 'Valid stock_date required' });
    }
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'At least one item is required' });
    }

    const validItems = items.filter(i => i.product_id && parseInt(i.quantity) > 0);
    if (!validItems.length) return res.status(400).json({ error: 'No valid quantities' });

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const created = [];
      for (const item of validItems) {
        const qty = parseInt(item.quantity);
        const [prods] = await conn.execute(
          'SELECT id, cost, mrp, stock_qty FROM extra_products WHERE id = ? AND store_id = ? AND is_active = 1 FOR UPDATE',
          [item.product_id, storeId]
        );
        if (!prods.length) throw new Error(`Product ${item.product_id} not found`);
        const p = prods[0];

        await conn.execute(
          `INSERT INTO extra_product_stock (product_id, store_id, quantity, unit_cost, sale_price, stock_date, note, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [p.id, storeId, qty, p.cost, p.mrp, stock_date, note || null, req.user?.username || req.user?.email || null]
        );
        await conn.execute(
          'UPDATE extra_products SET stock_qty = stock_qty + ? WHERE id = ?',
          [qty, p.id]
        );
        created.push({ product_id: p.id, quantity: qty });
      }
      await conn.commit();
      res.json({ success: true, added: created });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getStockHistory = async (req, res) => {
  try {
    const { id } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const [rows] = await db.execute(
      `SELECT s.id, s.product_id, p.name, s.quantity, s.unit_cost, s.sale_price,
              s.stock_date, s.note, s.created_by, s.created_at
       FROM extra_product_stock s
       JOIN extra_products p ON p.id = s.product_id
       WHERE s.product_id = ? AND s.store_id = ?
       ORDER BY s.stock_date DESC, s.id DESC`,
      [id, storeId]
    );
    res.json({ success: true, history: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// ---------- Sales ----------

const recordSale = async (req, res) => {
  try {
    const { sale_date, payment_type, customer_type, discount, items } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    if (!storeId) return res.status(400).json({ error: 'store_id required' });

    const saleDate = normalizeSaleDate(sale_date);
    if (!/^\d{4}-\d{2}-\d{2}/.test(saleDate)) {
      return res.status(400).json({ error: 'Valid sale_date required' });
    }
    const payment = String(payment_type || '').toLowerCase();
    if (!PAYMENT_TYPES.includes(payment)) {
      return res.status(400).json({ error: 'payment_type must be one of: ' + PAYMENT_TYPES.join(', ') });
    }
    const customer = CUSTOMER_TYPES.includes(customer_type) ? customer_type : 'walk-in';
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'At least one item is required' });
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      // Lock + validate each product's stock
      const saleItems = [];
      let gross = 0;
      let totalQty = 0;
      for (const item of items) {
        const qty = parseInt(item.quantity);
        if (!item.product_id || !(qty > 0)) continue;
        const [prods] = await conn.execute(
          'SELECT id, name, mrp, cost, stock_qty FROM extra_products WHERE id = ? AND store_id = ? AND is_active = 1 FOR UPDATE',
          [item.product_id, storeId]
        );
        if (!prods.length) throw new Error(`Product ${item.product_id} not found`);
        const p = prods[0];
        if (p.stock_qty < qty) throw new Error(`Insufficient stock for ${p.name} (have ${p.stock_qty}, need ${qty})`);

        const unitPrice = Number(p.mrp);
        const lineTotal = unitPrice * qty;
        gross += lineTotal;
        totalQty += qty;
        saleItems.push({ product_id: p.id, name: p.name, quantity: qty, unit_price: unitPrice, unit_cost: Number(p.cost) || 0, total_price: lineTotal });
      }
      if (!saleItems.length) throw new Error('No valid items');

      const disc = Math.min(Math.max(0, Number(discount) || 0), gross);
      const net = gross - disc;

      const [saleResult] = await conn.execute(
        `INSERT INTO extra_sales (store_id, sale_date, payment_type, customer_type, discount, gross_total, net_total, items_count, staff_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [storeId, saleDate, payment, customer, disc, gross, net, totalQty, req.user?.username || req.user?.email || null]
      );
      const saleId = saleResult.insertId;

      for (const it of saleItems) {
        await conn.execute(
          `INSERT INTO extra_sale_items (sale_id, product_id, name, quantity, unit_price, unit_cost, total_price)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [saleId, it.product_id, it.name, it.quantity, it.unit_price, it.unit_cost, it.total_price]
        );
        await conn.execute(
          'UPDATE extra_products SET stock_qty = stock_qty - ? WHERE id = ?',
          [it.quantity, it.product_id]
        );
      }

      await conn.commit();
      res.json({ success: true, sale_id: saleId, gross_total: gross, discount: disc, net_total: net });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getSales = async (req, res) => {
  try {
    const { date } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id);
    if (!storeId) return res.status(400).json({ error: 'store_id required' });
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Valid date is required' });
    }

    const [sales] = await db.execute(
      `SELECT id, sale_date, payment_type, customer_type, discount, gross_total, net_total, items_count, staff_id, created_at
       FROM extra_sales
       WHERE store_id = ? AND DATE(sale_date) = ?
       ORDER BY sale_date DESC, id DESC`,
      [storeId, date]
    );

    const saleIds = sales.map(s => s.id);
    let itemsBySale = {};
    if (saleIds.length) {
      const [items] = await db.execute(
        `SELECT sale_id, product_id, name, quantity, unit_price, total_price
         FROM extra_sale_items WHERE sale_id IN (${saleIds.map(() => '?').join(',')})`,
        saleIds
      );
      items.forEach(i => {
        (itemsBySale[i.sale_id] = itemsBySale[i.sale_id] || []).push(i);
      });
    }

    const data = sales.map(s => ({ ...s, items: itemsBySale[s.id] || [] }));
    const summary = {
      totalTransactions: sales.length,
      totalItems: sales.reduce((a, s) => a + Number(s.items_count || 0), 0),
      totalSales: sales.reduce((a, s) => a + Number(s.net_total || 0), 0),
      grossSales: sales.reduce((a, s) => a + Number(s.gross_total || 0), 0),
      totalDiscount: sales.reduce((a, s) => a + Number(s.discount || 0), 0),
    };

    res.json({ success: true, data, summary });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  getProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  addStock,
  getStockHistory,
  recordSale,
  getSales,
};
