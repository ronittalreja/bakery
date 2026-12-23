// File: backend/routes/presence.js
// Live-presence endpoints (mounted behind server.js authMiddleware):
//   POST /api/presence/heartbeat - any authenticated user/device
//   POST /api/presence/leave     - explicit disconnect (best-effort)
//   GET  /api/presence/live      - super_admin only (developer live view)
const express = require('express');
const presence = require('../utils/presence');
const db = require('../config/database');
const logger = require('../utils/logger').createLogger('presence');

const router = express.Router();

router.post('/heartbeat', async (req, res) => {
  const { deviceKey, label } = req.body || {};
  try {
    await presence.heartbeat({
      userId: req.user.id,
      username: req.user.username,
      role: req.user.mappedRole || req.user.role,
      storeId: req.user.store_id || null,
      deviceKey: typeof deviceKey === 'string' ? deviceKey.slice(0, 64) : null,
      label: typeof label === 'string' ? label.slice(0, 60) : null,
    });
  } catch (e) {
    // Presence is best-effort — never fail the client's heartbeat
    logger.debug('heartbeat write failed:', e.message);
  }
  res.json({ success: true });
});

router.post('/leave', async (req, res) => {
  const { deviceKey } = req.body || {};
  try {
    await presence.leave(req.user.id, typeof deviceKey === 'string' ? deviceKey : null);
  } catch (e) {
    logger.debug('leave delete failed:', e.message);
  }
  res.json({ success: true });
});

router.get('/live', async (req, res) => {
  try {
    const role = req.user.mappedRole || req.user.role;
    if (role !== 'super_admin') {
      return res.status(403).json({ error: 'Super admin only' });
    }
    const [stores] = await db.execute('SELECT id, store_code, store_name FROM stores');
    const storeNames = new Map(stores.map((s) => [s.id, s]));
    res.json({ success: true, ...(await presence.getLive(storeNames)) });
  } catch (e) {
    logger.error('presence/live error:', e.message);
    res.status(500).json({ error: 'Failed to load live sessions' });
  }
});

module.exports = router;
