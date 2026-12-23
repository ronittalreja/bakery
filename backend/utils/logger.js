// File: backend/utils/logger.js
// Leveled logger — drop-in replacement for console.*.
//
//   const logger = require('../utils/logger').createLogger('sales');
//   logger.debug('per-item detail');   // silent unless DEBUG=1 or LOG_LEVEL=debug
//   logger.info('request summary');    // always on (default level: info)
//   logger.warn('degraded path');
//   logger.error('failure', err);
//
// Env:
//   LOG_LEVEL = error|warn|info|debug   (default: info)
//   DEBUG=1                             (forces debug level)
//
// Per-item / hot-loop diagnostics should use logger.debug so they stay
// available on demand without taxing every request.

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

const configured =
  process.env.DEBUG === '1' || process.env.DEBUG === 'true'
    ? 'debug'
    : (process.env.LOG_LEVEL || 'info').toLowerCase();

const threshold = LEVELS[configured] ?? LEVELS.info;

const stamp = () => new Date().toISOString();

const emit = (level, scope, args) => {
  if (LEVELS[level] > threshold) return;
  const prefix = `[${stamp()}] [${level.toUpperCase()}]${scope ? ` [${scope}]` : ''}`;
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  fn(prefix, ...args);
};

const createLogger = (scope) => ({
  error: (...args) => emit('error', scope, args),
  warn: (...args) => emit('warn', scope, args),
  info: (...args) => emit('info', scope, args),
  debug: (...args) => emit('debug', scope, args),
});

// Default logger for files that don't need a scope
const logger = createLogger(null);

module.exports = { createLogger, logger, LEVELS };
