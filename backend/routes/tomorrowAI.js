// Tomorrow AI Routes
// API endpoints for Tomorrow AI demand forecasting system

const express = require('express');
const router = express.Router();
const {
  syncSalesToTomorrowAI,
  fullHistoricalSync,
  syncAllStoresHistorical,
  getAllStoresSyncStatus,
  getDailySalesData,
  getSyncProgress
} = require('../controllers/tomorrowAIController');

// Sync sales data for a specific date
// POST /api/tomorrow-ai/sync
router.post('/sync', syncSalesToTomorrowAI);

// Full historical sync - syncs all historical data
// POST /api/tomorrow-ai/sync/historical
router.post('/sync/historical', fullHistoricalSync);

// Rebuild daily sales for ALL stores (picks up new/regrouped products)
// POST /api/tomorrow-ai/sync/all-stores
router.post('/sync/all-stores', syncAllStoresHistorical);

// Poll background all-stores sync progress
// GET /api/tomorrow-ai/sync/all-stores/status
router.get('/sync/all-stores/status', getAllStoresSyncStatus);

// Get sync progress
// GET /api/tomorrow-ai/sync/progress
router.get('/sync/progress', getSyncProgress);

// Get daily sales data for inspection
// GET /api/tomorrow-ai/daily-sales
router.get('/daily-sales', getDailySalesData);

module.exports = router;
