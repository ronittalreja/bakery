// Store Setup routes — super_admin only, except /monitor (token-gated
// for the GitHub Action monitor).
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/storeSetupController');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

const superAdminOnly = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ success: false, error: 'No token provided' });
    const decoded = jwt.verify(token, getJwtSecret());
    const mapped = { staff: 'store_manager', admin: 'super_admin' }[decoded.role] || decoded.role;
    if (mapped !== 'super_admin') {
      return res.status(403).json({ success: false, error: 'Super admin only' });
    }
    req.user = { ...decoded, mappedRole: mapped };
    next();
  } catch (e) {
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }
};

// Token-gated monitor endpoint for GitHub Actions (no JWT)
router.get('/monitor', ctrl.monitorStatus);

// Sync trigger: monitor token OR super_admin JWT
router.post('/sync-now', async (req, res, next) => {
  const token = req.headers['x-monitor-token'];
  if (process.env.SETUP_MONITOR_TOKEN && token === process.env.SETUP_MONITOR_TOKEN) {
    return ctrl.syncNow(req, res);
  }
  next();
}, superAdminOnly, ctrl.syncNow);

router.use(superAdminOnly);

router.post('/', ctrl.createSetup);
router.get('/', ctrl.listSetups);
router.get('/sync-status', ctrl.syncStatus);
router.get('/uploads-today', ctrl.uploadsToday);
router.post('/run-sync', ctrl.runSync);
router.post('/sync-store', ctrl.syncStoreNow);
router.post('/noninbox', ctrl.startNonInbox);
router.patch('/:id/senders', ctrl.updateSenders);
router.get('/:id', ctrl.getSetup);
router.patch('/:id/email-config', ctrl.saveEmailConfig);
router.post('/:id/counts', ctrl.startCounts);
router.post('/:id/start', ctrl.startSetup);
router.post('/:id/retry-failed', ctrl.retryFailed);
router.post('/:id/retry-task', ctrl.retryTask);
router.post('/:id/repass-skipped', ctrl.repassSkipped);
router.get('/:id/item-logs', ctrl.getItemLogs);
router.post('/:id/skip', ctrl.skipSetup);
router.post('/:id/reset', ctrl.resetSetup);
router.post('/:id/cancel', ctrl.cancelSetup);
router.delete('/:id', ctrl.deleteSetup);

module.exports = router;
