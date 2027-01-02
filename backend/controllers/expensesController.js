const Expense = require('../models/Expense');
const db = require('../config/database');
const { istDateString } = require('../utils/businessDates');
const { resolveStoreId } = require('../utils/storeScope');
const productCategories = require('../utils/productCategories');

const getExpenses = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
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
      
      
      const [expenses] = await db.execute(
        'SELECT * FROM expenses WHERE YEAR(expense_date) = ? AND store_id = ?',
        [yearToUse, storeId]
      );
      
      return res.json({ success: true, expenses });
    }
    
    // Return demo data if demo user
    
    
    const expenses = await Expense.findAll(month, year, storeId);
    
    res.json({ success: true, expenses });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createExpense = async (req, res) => {
  try {
    const { expenseDate, category, description, amount } = req.body;
    const staffId = req.user.id;
    const storeId = resolveStoreId(req, req.body?.store_id || req.query.store_id) || req.user?.store_id;
    
    const expense = await Expense.create({
      expenseDate, category, description, amount, staffId, storeId
    });
    
    res.json({ success: true, expense });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const { expenseDate, category, description, amount } = req.body;
    
    const expense = await Expense.update(id, {
      expenseDate, category, description, amount
    });
    
    if (!expense) {
      return res.status(404).json({ error: 'Expense not found' });
    }
    
    res.json({ success: true, expense });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteExpense = async (req, res) => {
  try {
    const { id } = req.params;
    
    const result = await Expense.delete(id);
    
    if (!result) {
      return res.status(404).json({ error: 'Expense not found' });
    }
    
    res.json({ success: true, message: 'Expense deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Auto-expense rows for product categories flagged is_expense (e.g.
// "Other Expenses"): one row per product, summed over invoice items in the
// requested month/year, scoped to the store.
const getCategoryExpenses = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    const mNum = parseInt(month, 10);
    const yNum = parseInt(year, 10);
    const useMonth = Number.isFinite(mNum) && mNum >= 1 && mNum <= 12;
    if (!Number.isFinite(yNum)) {
      return res.status(400).json({ success: false, error: 'Valid year parameter is required' });
    }

    await productCategories.ensureTable();

    const dateCond = useMonth
      ? 'MONTH(i.invoice_date) = ? AND YEAR(i.invoice_date) = ?'
      : 'YEAR(i.invoice_date) = ?';
    const dateParams = useMonth ? [mNum, yNum] : [yNum];

    const [rows] = await db.execute(`
      SELECT ii.item_code,
             MAX(COALESCE(NULLIF(p.name, ''), ii.product_name)) AS product_name,
             MAX(pc.name) AS category_name,
             MAX(pc.slug) AS category_slug,
             SUM(ii.total) AS total_amount,
             COUNT(DISTINCT i.id) AS invoice_count
      FROM invoice_items ii
      JOIN invoices i ON ii.invoice_id = i.id
      JOIN (
        SELECT item_code, MAX(name) AS name, MAX(category) AS category
        FROM products
        GROUP BY item_code
      ) p ON p.item_code = ii.item_code
      JOIN product_categories pc ON (pc.slug = p.category OR pc.name = p.category) AND pc.is_expense = 1
      WHERE ${storeId ? 'i.store_id = ? AND ' : ''}${dateCond}
      GROUP BY ii.item_code
      ORDER BY total_amount DESC
    `, storeId ? [storeId, ...dateParams] : dateParams);

    res.json({
      success: true,
      expenses: rows.map((r) => ({
        ...r,
        total_amount: Number(r.total_amount || 0),
        invoice_count: Number(r.invoice_count || 0),
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getExpenseSummary = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
    const summary = await Expense.getSummary(month, year, storeId);
    res.json({ success: true, summary });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  getExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  getExpenseSummary,
  getCategoryExpenses
};