const jwt = require('jsonwebtoken');
const db = require('../config/database');

// Sessions reset daily at midnight IST — reject tokens issued on a
// previous IST calendar day even if the JWT exp hasn't been reached.
// Module-level formatter — per-call construction is wasteful on every request.
const IST_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const istDayKey = (d) => IST_DAY_FORMAT.format(d);

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');

    if (!token) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { getJwtSecret } = require('../utils/jwtSecret');
    const decoded = jwt.verify(token, getJwtSecret());

    if (
      decoded.iat &&
      istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())
    ) {
      return res.status(401).json({ error: 'Session expired', sessionExpired: true });
    }

    // Tokens issued before store_id was added to the payload won't have it -
    // backfill from the users table so store-scoped routes keep working
    if (!decoded.store_id && decoded.id) {
      try {
        const [users] = await db.execute('SELECT store_id FROM users WHERE id = ?', [decoded.id]);
        if (users.length > 0 && users[0].store_id) {
          decoded.store_id = users[0].store_id;
        }
      } catch (err) {
        console.error('Error backfilling store_id:', err.message);
      }
    }

    req.user = decoded;

    // Inject store_id from token for use in controllers
    if (decoded.store_id) {
      req.store_id = decoded.store_id;
    }

    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    res.status(401).json({ error: 'Invalid token' });
  }
};

/**
 * Role-based authorization middleware
 * Checks if user has one of the required roles
 */
const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    const user = req.user;
    
    if (!user || !user.role) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    
    // Super admin has access to everything
    if (user.role === 'super_admin') {
      return next();
    }
    
    if (!allowedRoles.includes(user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    
    next();
  };
};

module.exports = { auth, authorize };