const logger = require('./utils/logger').createLogger('server');
// File: backend/server.js
require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const compression = require('compression');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');
const morgan = require('morgan');
const db = require('./config/database');
const { creditNoteUpload } = require('./utils/cloudinary');
const { getJwtSecret } = require('./utils/jwtSecret');
const { isStoreActive } = require('./utils/storeStatus');
const birthdayRoutes = require("./routes/birthdayRoutes");

dotenv.config();

const app = express();

// Middleware
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'https://mongenie.vercel.app',
  process.env.FRONTEND_URL // Allow custom frontend URL
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, Postman, etc.)
    if (!origin) return callback(null, true);

    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));
app.use(helmet());
app.use(compression());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Minimal request log: method + path (query string stripped — it can carry
// tokens) + status + duration. Health checks are skipped to reduce noise.
app.use(morgan(
  (tokens, req, res) => {
    const path = (req.originalUrl || req.url || '').split('?')[0];
    return `${req.method} ${path} ${res.statusCode} ${tokens['response-time'](req, res)} ms`;
  },
  { skip: (req) => req.path === '/health' }
));

// Sessions reset daily at midnight IST — reject tokens issued on a
// previous IST calendar day even if the JWT exp hasn't been reached.
// Formatter is module-level: constructing Intl.DateTimeFormat per request
// is surprisingly expensive on the hot auth path.
const IST_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const istDayKey = (d) => IST_DAY_FORMAT.format(d);

// Auth middleware
const authMiddleware = (roles = []) => async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) {
    logger.error('No token provided:', req.method, req.path);
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    const decoded = jwt.verify(token, getJwtSecret());

    if (
      decoded.iat &&
      istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())
    ) {
      return res.status(401).json({ error: 'Session expired', sessionExpired: true });
    }

    // Map old roles to new multi-tenant roles
    const roleMapping = {
      'staff': 'store_manager',
      'admin': 'super_admin'
    };
    const mappedRole = roleMapping[decoded.role] || decoded.role;
    
    // If store_id is missing from token, fetch it from database
    if (!decoded.store_id && decoded.id) {
      try {
        const [users] = await db.execute('SELECT store_id FROM users WHERE id = ?', [decoded.id]);
        if (users.length > 0) {
          decoded.store_id = users[0].store_id;
        }
      } catch (err) {
        logger.error('Error fetching store_id from database:', err);
      }
    }
    
    // Store on/off switch: inactive stores lose access immediately.
    // Super admins are never blocked (they manage the switch itself).
    // Fails open on DB errors so a status-lookup blip can't take down auth.
    if (mappedRole !== 'super_admin' && decoded.store_id) {
      try {
        if (!(await isStoreActive(decoded.store_id))) {
          return res.status(401).json({
            error: 'This store is currently inactive — contact your administrator',
            storeInactive: true,
          });
        }
      } catch (e) {
        logger.warn(`[auth] store status check failed for store ${decoded.store_id}: ${e.message}`);
      }
    }

    // Check if user has required role (or is super_admin)
    if (roles.length && !roles.includes(mappedRole) && !roles.includes(decoded.role) && mappedRole !== 'super_admin') {
      logger.error('Forbidden: Invalid role:', decoded.role, '(mapped:', mappedRole, ')', req.method, req.path);
      return res.status(403).json({ error: 'Forbidden: Invalid role' });
    }
    
    req.user = { ...decoded, mappedRole };
    next();
  } catch (error) {
    logger.error('Auth middleware error:', error.message, req.method, req.path);
    res.status(401).json({ error: 'Invalid token' });
  }
};

// Rate limiting — brute-force protection on credential endpoints.
// Login: 10 attempts per 15 min per IP. Public birthday form: 30 per 15 min.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many login attempts — try again in 15 minutes" },
});
const publicFormLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many submissions — try again later" },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/birthdays/register', publicFormLimiter);

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/stores', authMiddleware(), require('./routes/stores'));
app.use('/api/invoices', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/invoices'));
app.use('/api/credit-notes', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/creditNotes'));
app.use('/api/stock', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/stock'));
app.use('/api/sales', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/sales'));
app.use('/api/add-sales', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/add-sales'));
app.use('/api/returns', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/returns'));
app.use('/api/decorations', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/decorations'));
app.use('/api/expenses', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/expenses'));
app.use('/api/reports', authMiddleware(['super_admin']), require('./routes/reports'));
app.use('/api/ros-receipts', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/rosReceipts'));
app.use('/api/insights', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/insights'));
app.use('/api/taxation', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/taxation'));
app.use('/api/extra-products', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/extraProducts'));
app.use('/api/tomorrow-ai/products', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIProducts'));
app.use('/api/tomorrow-ai', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAI'));
app.use('/api/tomorrow-ai/features', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIFeatures'));
app.use('/api/tomorrow-ai/model', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIModel'));
app.use('/api/tomorrow-ai/events', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIEvents'));
app.use('/api/products', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/products'));
app.use('/api/analytics', authMiddleware(['super_admin', 'store_manager']), require('./routes/analytics'));
app.use("/api/birthdays", birthdayRoutes);
app.use('/api/store-setup', require('./routes/storeSetup'));
app.use('/api/presence', authMiddleware(), require('./routes/presence'));
app.use('/api/documents', authMiddleware(), require('./routes/documents'));

// Background jobs — started exactly once, in the cluster primary (or the
// single process when clustering is disabled). Workers must NOT run these
// or every cron would fire N times (duplicate WhatsApp/email sends).
function startBackgroundJobs() {
  // Resume any store-setup imports interrupted by a restart/deploy
  setImmediate(() => require('./jobs/storeSetupWorker').resumeActiveSetups());

  // Fixed events roll-forward - every Oct 31 creates next year's fixed event dates
  require('./jobs/rollForwardFixedEvents').start();

  // Birthday/anniversary WhatsApp reminders - daily 09:00 IST
  require('./jobs/birthdayReminderJob').start();

  // Events AI auto-sync - daily 23:55 IST (today) + 00:30 IST (yesterday), all stores
  require('./jobs/tomorrowAISyncJob').start();

  // Hourly per-store email sync (replaces flaky GH Actions cron) + run summary email
  require('./jobs/storeSyncJob').start();

  // Daily upload digest email - 23:55 IST (no-ops until EMAIL_* env vars set)
  require('./jobs/uploadDigestJob').start();

  // Cloudinary backup cleanup - daily 23:59 IST, deletes raw PDFs older than CLOUDINARY_RETENTION_DAYS (default 7)
  require('./jobs/cloudinaryCleanupJob').start();
}


// Health check — real dependency checks so monitors can detect outages.
// Returns 503 when MySQL is unreachable; includes DB pool + parse-worker stats.
app.get('/health', async (req, res) => {
  const health = {
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.floor(process.uptime()),
    db: 'unknown',
  };
  try {
    await db.execute('SELECT 1');
    health.db = 'up';
  } catch (e) {
    health.status = 'degraded';
    health.db = 'down';
    health.db_error = e.message;
    return res.status(503).json(health);
  }

  // mysql2 pool internals: total/free connections + waiting queue
  try {
    health.db_pool = {
      connection_limit: db.pool?.config?.connectionLimit ?? null,
      total: db.pool?._allConnections?.length ?? null,
      free: db.pool?._freeConnections?.length ?? null,
      queued: db.pool?._connectionQueue?.length ?? null,
    };
  } catch {}

  try {
    health.parse_pool = require('./utils/parsePool').stats();
  } catch {}

  res.json(health);
});

// Error handling
app.use((err, req, res, next) => {
  logger.error('Error details:', err.stack, 'Request:', req.method, req.path);
  res.status(500).json({ error: 'Something went wrong!' });
});

// 404 handler
app.use('*', (req, res) => {
  logger.error('404 Not Found:', req.method, req.path);
  res.status(404).json({ error: 'Endpoint not found' });
});
app.disable('etag'); // Disable ETag globally
const PORT = process.env.PORT || 5000;

// ---------------------------------------------------------------------------
// Cluster mode: N worker processes share the port via the cluster module.
//  - Primary: runs migrations + background jobs once, forks/monitors workers.
//  - Workers: serve HTTP only (migrations/jobs already handled by primary).
// Disable with CLUSTER=0 (single process, same as before).
// ---------------------------------------------------------------------------
const cluster = require('cluster');
const os = require('os');

const CLUSTER_ENABLED = process.env.CLUSTER !== '0';
// Render instances (512Mi–2Gi) can't feed multiple Node processes + parse
// pools — default to a single worker there unless CLUSTER_WORKERS is set.
const IS_RENDER = !!process.env.RENDER;
const WORKER_COUNT = Math.max(
  1,
  parseInt(process.env.CLUSTER_WORKERS || '0', 10) ||
    (IS_RENDER ? 1 : Math.min(os.cpus().length || 2, 4))
);

// Versioned, tracked migrations (backend/migrations/NNN_*.js).
// Replaces the old inline boot block; each migration runs once and is
// recorded in the schema_migrations table.
async function runMigrations() {
  try {
    await require('./migrations/runner').run();
  } catch (e) {
    logger.warn('Migration runner warning:', e.message);
  }
}

// Starts the HTTP listener + graceful shutdown for THIS process.
// Called by every worker, and by the primary itself when CLUSTER=0.
function startHttpServer() {
  const server = app.listen(PORT, () => {
    logger.info(`Server running on port ${PORT} (pid ${process.pid}${cluster.worker ? `, worker ${cluster.worker.id}` : ''})`);
  });

  // Graceful shutdown: stop accepting new connections, let in-flight
  // requests finish (uploads/transactions complete or roll back), then
  // close per-store DB pools and the main pool before exiting.
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[server] ${signal} received — draining connections (pid ${process.pid})`);

    // Force-exit if drains take too long (stuck uploads, hung sockets)
    const forceTimer = setTimeout(() => {
      logger.error('[server] shutdown timed out — forcing exit');
      process.exit(1);
    }, 15000);
    if (forceTimer.unref) forceTimer.unref();

    server.close(async () => {
      logger.info('[server] all connections drained — closing DB pools');
      try { await require('./config/storePools').closeAll(); } catch (e) { logger.warn('[server] storePools closeAll:', e.message); }
      try { await db.end(); } catch (e) { logger.warn('[server] db.end:', e.message); }
      clearTimeout(forceTimer);
      logger.info('[server] shutdown complete');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  return server;
}

async function bootPrimary() {
  await runMigrations();
  startBackgroundJobs();

  if (!CLUSTER_ENABLED || WORKER_COUNT <= 1) {
    startHttpServer();
    return;
  }

  logger.info(`[cluster] primary pid ${process.pid} forking ${WORKER_COUNT} workers`);
  let shuttingDown = false;

  const forkWorker = () => {
    if (shuttingDown) return;
    cluster.fork();
  };
  for (let i = 0; i < WORKER_COUNT; i++) forkWorker();

  // Restart crashed workers (small delay avoids crash-loop hammering)
  cluster.on('exit', (worker, code, signal) => {
    if (shuttingDown) return;
    logger.warn(`[cluster] worker ${worker.id} exited (code=${code}, signal=${signal}) — restarting`);
    setTimeout(forkWorker, 1000);
  });

  // Cascade shutdown: tell workers to drain, wait for them, then close
  // the primary's own DB pool (used by background jobs) and exit.
  const shutdownPrimary = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[cluster] ${signal} received — forwarding to ${WORKER_COUNT} workers`);

    const forceTimer = setTimeout(() => {
      logger.error('[cluster] workers did not drain in time — killing');
      for (const id in cluster.workers) {
        try { cluster.workers[id].kill('SIGKILL'); } catch {}
      }
      process.exit(1);
    }, 25000);
    if (forceTimer.unref) forceTimer.unref();

    const workers = Object.values(cluster.workers);
    let exited = 0;
    const expected = workers.length;
    if (expected === 0) {
      clearTimeout(forceTimer);
      await finishPrimaryShutdown();
      return;
    }
    for (const w of workers) {
      w.on('exit', () => {
        exited += 1;
        if (exited >= expected) {
          clearTimeout(forceTimer);
          finishPrimaryShutdown();
        }
      });
      try { w.kill(signal); } catch {}
    }
  };

  const finishPrimaryShutdown = async () => {
    logger.info('[cluster] all workers exited — closing primary DB pool');
    try { await require('./config/storePools').closeAll(); } catch {}
    try { await db.end(); } catch (e) { logger.warn('[cluster] db.end:', e.message); }
    logger.info('[cluster] shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdownPrimary('SIGTERM'));
  process.on('SIGINT', () => shutdownPrimary('SIGINT'));
}

(async () => {
  if (cluster.isPrimary) {
    await bootPrimary();
  } else {
    // Worker process — HTTP only. Migrations and jobs run in the primary.
    startHttpServer();
  }
})();