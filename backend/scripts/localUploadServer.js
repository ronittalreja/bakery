// Minimal upload-only server for local email-sync runs.
// Mounts ONLY the three document upload routers with the same auth logic as
// server.js — no migrations, no cron jobs, so running it can't fire
// WhatsApp/email side effects. Listens on :5000 where storeSetupWorker's
// uploadPdf() expects the backend.
require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../config/database');
const { getJwtSecret } = require('../utils/jwtSecret');
const { isStoreActive } = require('../utils/storeStatus');
const logger = require('../utils/logger').createLogger('localUploadServer');

const IST_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
const istDayKey = (d) => IST_DAY_FORMAT.format(d);

const authMiddleware = (roles = []) => async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (decoded.iat && istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())) {
      return res.status(401).json({ error: 'Session expired', sessionExpired: true });
    }
    const roleMapping = { staff: 'store_manager', admin: 'super_admin' };
    const mappedRole = roleMapping[decoded.role] || decoded.role;
    if (!decoded.store_id && decoded.id) {
      try {
        const [users] = await db.execute('SELECT store_id FROM users WHERE id = ?', [decoded.id]);
        if (users.length) decoded.store_id = users[0].store_id;
      } catch (e) { logger.error('store_id lookup:', e.message); }
    }
    if (mappedRole !== 'super_admin' && decoded.store_id) {
      try {
        if (!(await isStoreActive(decoded.store_id))) {
          return res.status(401).json({ error: 'store inactive', storeInactive: true });
        }
      } catch (e) { /* fail open like server.js */ }
    }
    if (roles.length && !roles.includes(mappedRole) && !roles.includes(decoded.role) && mappedRole !== 'super_admin') {
      return res.status(403).json({ error: 'Forbidden: Invalid role' });
    }
    req.user = { ...decoded, mappedRole };
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

const app = express();
const ROLES = ['store_manager', 'staff', 'super_admin'];
app.use('/api/invoices', authMiddleware(ROLES), require('../routes/invoices'));
app.use('/api/credit-notes', authMiddleware(ROLES), require('../routes/creditNotes'));
app.use('/api/ros-receipts', authMiddleware(ROLES), require('../routes/rosReceipts'));
app.get('/health', (req, res) => res.json({ ok: true }));

const port = process.env.PORT || 5000;
app.listen(port, () => logger.info(`local upload server on :${port}`));
