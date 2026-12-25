const express = require('express');
const router = express.Router();
const { getExpenses, createExpense, updateExpense, deleteExpense, getExpenseSummary, getCategoryExpenses } = require('../controllers/expensesController');

router.get('/', getExpenses); // ?month&year
router.get('/category-expenses', getCategoryExpenses); // ?month&year — auto expenses from is_expense product categories
router.post('/', createExpense);
router.put('/:id', updateExpense);
router.delete('/:id', deleteExpense);
router.get('/summary', getExpenseSummary); // ?month&year

module.exports = router;