const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/taxationController');

router.get('/summary', ctrl.getTaxationSummary);
router.get('/export', ctrl.exportTaxation);

module.exports = router;
