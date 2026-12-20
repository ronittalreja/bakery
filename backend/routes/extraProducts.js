const express = require('express');
const router = express.Router();
const {
  getProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  addStock,
  getStockHistory,
  recordSale,
  getSales,
} = require('../controllers/extraProductsController');

router.get('/products', getProducts);
router.post('/products', createProduct);
router.put('/products/:id', updateProduct);
router.delete('/products/:id', deleteProduct);
router.post('/stock', addStock);
router.get('/products/:id/history', getStockHistory);
router.post('/sales', recordSale);
router.get('/sales', getSales);

module.exports = router;
