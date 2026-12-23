// FRESH bulk upload — ALL YEARS, fully automatic.
// Runs 2023 -> 2024 -> 2025 -> 2026 sequentially, then rebuilds price changes.
//
// Usage (from backend/):
//   node scripts/bulkUploadFRESH_ALL.js
//
// Env: STORE_ID (default 1 = R3309), CONCURRENCY (default 2),
//      BULKPDFS_DIR (default ../BULKPDFS), FRESH_SYNC_AI=0 to skip AI resync.

const path = require('path');
const { spawnSync } = require('child_process');

const YEARS = ['2023', '2024', '2025', '2026'];
const storeId = process.env.STORE_ID || '1';
const bulkPdfsDir = process.env.BULKPDFS_DIR
  ? path.resolve(process.env.BULKPDFS_DIR)
  : path.join(__dirname, '..', 'BULKPDFS');

function run(script, args = []) {
  console.log(`\n${'#'.repeat(60)}`);
  console.log(`# ${script} ${args.join(' ')}`);
  console.log(`${'#'.repeat(60)}\n`);
  const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    stdio: 'inherit',
    env: { ...process.env, STORE_ID: storeId },
  });
  if (r.status !== 0) {
    console.error(`\n!! ${script} exited with code ${r.status} — stopping pipeline`);
    process.exit(r.status || 1);
  }
}

console.log('FRESH BULK UPLOAD — ALL YEARS');
console.log(`PDFs dir: ${bulkPdfsDir}`);
console.log(`store_id: ${storeId}`);
console.log(`Started: ${new Date().toISOString()}\n`);

for (const year of YEARS) {
  const yearDir = path.join(bulkPdfsDir, year);
  run(`bulkUploadFRESH${year}.js`, [yearDir]);
}

// Final: rebuild chronological price-change flags + reset product prices to latest
run('rebuildPriceChanges.js', [storeId]);

console.log('\n' + '='.repeat(60));
console.log('ALL DONE — uploads + price rebuild complete');
console.log('='.repeat(60));
