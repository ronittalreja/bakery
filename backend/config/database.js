// File: backend/config/database.js
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || 'pass123',
  database: process.env.DB_NAME || 'monginis_db',
  port: process.env.DB_PORT || 3306,
  connectionLimit: parseInt(process.env.DB_POOL_CONNECTION_LIMIT || '40', 10),
  // Same resilience settings as config/storePools.js — queue instead of
  // erroring when the pool is saturated, and fail fast on unreachable DB.
  waitForConnections: true,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  connectTimeout: parseInt(process.env.DB_CONNECT_TIMEOUT_MS || '20000', 10),
  // DATETIME columns like sales.sale_date store IST wall-clock time. Return
  // them as 'YYYY-MM-DD HH:mm:ss' strings so the API doesn't mislabel the
  // wall-clock as a UTC instant (which shifted displayed times by +5:30).
  typeCast: function (field, next) {
    if (field.type === 'DATETIME' && field.name === 'sale_date') {
      return field.string();
    }
    return next();
  },
  ssl: process.env.NODE_ENV === 'production' ? {
    rejectUnauthorized: false
  } : (process.env.DB_HOST && /aivencloud\.com|tidbcloud\.com/.test(process.env.DB_HOST) ? {
    rejectUnauthorized: false
  } : false)
});

module.exports = pool;