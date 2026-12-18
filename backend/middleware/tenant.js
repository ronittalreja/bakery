// File: backend/middleware/tenant.js
//
// Authentication + tenant resolution.
//
// Responsibilities, in order:
//   1. Verify the caller (JWT or service key).
//   2. Decide which store database this request is allowed to touch.
//   3. Bind that database to the request's async context.
//
// Everything downstream (controllers, models) then runs against exactly one
// store database without any extra plumbing.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const registry = require('../config/registry');
const tenantContext = require('../config/tenantContext');
const { demoModeMiddleware } = require('./demoMode');

const ROLE_MAP = { staff: 'store_manager', admin: 'super_admin' };
const TENANT_ROLES = ['store_manager', 'area_manager', 'regional_manager', 'super_admin'];

function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET must be set in production');
    }
    return 'your_jwt_secret';
  }
  return secret;
}

function safeEqual(a, b) {
  if (!a || !b) return false;
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function firstValue(value) {
  if (Array.isArray(value)) return value.length ? value[value.length - 1] : undefined;
  return value;
}

function numericStoreId(value) {
  const raw = firstValue(value);
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function requestedStoreId(req) {
  return (
    numericStoreId(req.header('x-store-id')) ||
    numericStoreId(req.params && req.params.storeId) ||
    numericStoreId(req.query && req.query.store_id) ||
    numericStoreId(req.body && req.body.store_id) ||
    null
  );
}

async function loadTokenUser(req) {
  const token = req.header('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return { error: 'No token provided' };

  let decoded;
  try {
    decoded = jwt.verify(token, jwtSecret());
  } catch (err) {
    return { error: 'Invalid token' };
  }

  const mappedRole = ROLE_MAP[decoded.role] || decoded.role;

  let storeId = numericStoreId(decoded.store_id);
  if (!storeId && decoded.id) {
    try {
      const user = await registry.findUserById(decoded.id);
      if (user) storeId = numericStoreId(user.store_id);
    } catch (err) {
      console.error('[tenant] failed resolving store from user record:', err.message);
    }
  }

  return {
    user: {
      ...decoded,
      store_id: storeId,
      mappedRole,
    },
    isDemo: Boolean(decoded.isDemo),
  };
}

function serviceIdentity() {
  return {
    user: {
      id: 0,
      username: 'service:email-processor',
      role: 'super_admin',
      mappedRole: 'super_admin',
      store_id: null,
      isDemo: false,
      isService: true,
    },
    isDemo: false,
    isService: true,
  };
}

/**
 * Verify the caller only. No tenant binding. Used by control-plane routes
 * such as /api/stores that must work even when no store is selected yet.
 */
async function authenticateOnly(req, res, next) {
  const adminKey = process.env.ADMIN_API_KEY;
  if (adminKey && safeEqual(req.header('x-admin-key'), adminKey)) {
    req.user = serviceIdentity().user;
    req.isService = true;
    return next();
  }

  const result = await loadTokenUser(req);
  if (result.error) {
    return res.status(401).json({ error: result.error });
  }
  req.user = result.user;
  req.isDemo = result.isDemo;
  next();
}

/**
 * Authenticate, resolve the target store, bind the tenant context, then
 * continue. This is the middleware every business router uses.
 */
function authMiddleware(roles = []) {
  return async (req, res, next) => {
    try {
      let identity;

      const adminKey = process.env.ADMIN_API_KEY;
      if (adminKey && safeEqual(req.header('x-admin-key'), adminKey)) {
        identity = serviceIdentity();
        req.isService = true;
        if (!identity.user.store_id) {
          const code = req.header('x-store-code');
          if (code) {
            const store = await registry.getStoreByCode(code);
            if (!store) return res.status(404).json({ error: `Unknown store code: ${code}` });
            identity.user.store_id = Number(store.id);
          }
        }
      } else {
        identity = await loadTokenUser(req);
        if (identity.error) {
          console.error('[tenant] auth rejected:', identity.error, req.method, req.path);
          return res.status(401).json({ error: identity.error });
        }
      }

      const { user } = identity;
      const role = user.mappedRole || user.role;

      if (
        roles.length &&
        !roles.includes(role) &&
        !roles.includes(user.role) &&
        role !== 'super_admin' &&
        !user.isDemo
      ) {
        return res.status(403).json({ error: 'Forbidden: Invalid role' });
      }

      if (!registry.isMultiMode()) {
        // Legacy behaviour: one shared database.
        req.user = { ...user, mappedRole: role };
        req.store_id = numericStoreId(user.store_id);
        return demoModeMiddleware(req, res, next);
      }

      const requested = requestedStoreId(req);
      let targetId;

      if (role === 'super_admin' || user.isService) {
        targetId = requested || numericStoreId(user.store_id);
      } else {
        if (requested && requested !== numericStoreId(user.store_id)) {
          return res.status(403).json({ error: 'Access denied: store does not match your account' });
        }
        targetId = numericStoreId(user.store_id);
      }

      if (!targetId) {
        return res.status(400).json({ error: 'No store selected. Send X-Store-Id header.' });
      }

      const store = await registry.getStoreById(targetId);
      if (!store) {
        return res.status(404).json({ error: `Store ${targetId} not found` });
      }
      if (store.status !== 'active') {
        return res.status(403).json({ error: `Store ${store.store_code} is ${store.status}` });
      }
      if (store.db_status !== 'ready' || !store.db_name) {
        return res.status(503).json({
          error: `Store ${store.store_code} is not provisioned yet`,
          code: 'STORE_NOT_PROVISIONED',
        });
      }

      // Pin the request to this store. Downstream code may still read
      // req.user.store_id / req.store_id; both are now authoritative.
      req.user = { ...user, mappedRole: role, store_id: Number(store.id) };
      req.store_id = Number(store.id);
      req.tenant = {
        storeId: Number(store.id),
        storeCode: store.store_code,
        dbName: store.db_name,
      };

      if (req.query && Object.prototype.hasOwnProperty.call(req.query, 'store_id')) {
        req.query.store_id = String(store.id);
      }
      if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
        // Prevents a store manager from smuggling another store id in the
        // payload of endpoints that trust req.body.store_id.
        req.body.store_id = Number(store.id);
      }

      tenantContext.run(
        {
          storeId: Number(store.id),
          storeCode: store.store_code,
          dbName: store.db_name,
          role,
        },
        () => demoModeMiddleware(req, res, next)
      );
    } catch (error) {
      console.error('[tenant] resolution failed:', error);
      res.status(500).json({ error: 'Failed to resolve store context' });
    }
  };
}

function requireRole(...allowed) {
  return (req, res, next) => {
    const role = req.user && (req.user.mappedRole || req.user.role);
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (role === 'super_admin') return next();
    if (!allowed.includes(role) && !allowed.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

module.exports = {
  authMiddleware,
  authenticateOnly,
  requireRole,
  TENANT_ROLES,
  ROLE_MAP,
};
