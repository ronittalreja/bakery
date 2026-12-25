const express = require('express');
const router = express.Router();
const { getAllProducts, getMasterProducts, getProduct, createProduct, updateProduct, bulkUpdateProducts, deleteProduct, getProductByItemCode, syncUnmappedProduct, syncAllUnmappedProducts } = require('../controllers/productsController');
const { getCategories, createCategory, updateCategory } = require('../controllers/productCategoriesController');

router.get('/', getAllProducts);
router.get('/categories', getCategories);
router.post('/categories', createCategory);
router.put('/categories/:id', updateCategory);
router.get('/master', getMasterProducts);
router.get('/search/:itemCode', getProductByItemCode);
router.get('/:id', getProduct);
router.post('/', createProduct);
router.put('/bulk-update', bulkUpdateProducts);
router.put('/:id', updateProduct);
router.delete('/:id', deleteProduct);
router.post('/sync-unmapped', syncUnmappedProduct);
router.post('/sync-all-unmapped', syncAllUnmappedProducts);

module.exports = router;
