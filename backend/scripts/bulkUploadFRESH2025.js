// FRESH bulk upload — 2025
// Usage: node scripts/bulkUploadFRESH2025.js [path-to-year-folder]
//   default folder: ../../newemail/2025   (override via argv[2] or env FRESH_DIR)
//   STORE_ID env overrides store (default 1 = R3309). CONCURRENCY env (default 2).
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const path = require('path');
const { freshBulkUpload } = require('./freshUploadLib');

const YEAR = '2025';
const baseDir = process.argv[2] || process.env.FRESH_DIR || path.join(__dirname, '../../newemail', YEAR);
const storeId = parseInt(process.env.STORE_ID || '1', 10);
const concurrency = parseInt(process.env.CONCURRENCY || '2', 10);

freshBulkUpload({ year: YEAR, baseDir, storeId, concurrency })
  .then(() => process.exit(0))
  .catch((e) => { console.error('FATAL:', e); process.exit(1); });
