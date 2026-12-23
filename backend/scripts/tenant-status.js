#!/usr/bin/env node
// File: backend/scripts/tenant-status.js
//
// Health report for the multi-database deployment.
//
//   node scripts/tenant-status.js
//   node scripts/tenant-status.js --fix     # mark reachable databases as ready
//
// Read-only unless --fix is passed.

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: true });
process.env.TENANCY_MODE = 'multi_db';

const registry = require('../config/registry');
const storePools = require('../config/storePools');

const REQUIRED_TABLES = [
  'products', 'decorations', 'stock_batches', 'stock_adjustments',
  'sales', 'sale_items', 'returns', 'expenses',
  'invoices', 'invoice_items', 'credit_notes', 'ros_receipts',
  'ros_receipt_cleared_items',
  'tomorrow_ai_product_master', 'tomorrow_ai_product_aliases', 'tomorrow_ai_events',
  'tomorrow_ai_daily_sales', 'tomorrow_ai_predictions', 'tomorrow_ai_features',
  'tomorrow_ai_sync_log', 'store_meta',
];

async function inspectStore(store) {
  const result = { store, ok: true, issues: [] };
  if (!store.db_name) {
    result.ok = false;
    result.issues.push('no db_name');
    return result;
  }
  try {
    const [tables] = await storePools.query(
      store.db_name,
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ?`,
      [store.db_name]
    );
    const present = new Set(tables.map((row) => row.name));
    const missing = REQUIRED_TABLES.filter((table) => !present.has(table));
    if (missing.length) {
      result.ok = false;
      result.issues.push(`missing tables: ${missing.join(', ')}`);
    }

    if (present.has('store_meta')) {
      const [meta] = await storePools.query(
        store.db_name,
        "SELECT meta_value FROM store_meta WHERE meta_key = 'store_id'"
      );
      if (!meta.length || Number(meta[0].meta_value) !== Number(store.id)) {
        result.ok = false;
        result.issues.push(`store_meta.store_id=${meta.length ? meta[0].meta_value : 'missing'} (expected ${store.id})`);
      }
    }

    const counts = {};
    for (const table of ['products', 'invoices', 'sales', 'credit_notes', 'ros_receipts']) {
      if (!present.has(table)) continue;
      try {
        const [rows] = await storePools.query(store.db_name, `SELECT COUNT(*) AS n FROM \`${table}\``);
        counts[table] = rows[0].n;
      } catch (err) {
        counts[table] = 'ERR';
      }
    }
    result.counts = counts;
  } catch (error) {
    result.ok = false;
    result.issues.push(error.message);
  }
  return result;
}

async function main() {
  const fix = process.argv.includes('--fix');

  console.log('='.repeat(72));
  console.log('Tenant status');
  console.log('='.repeat(72));

  const health = await registry.healthCheck();
  console.log(`Registry: ${health.database} (${health.stores} store rows)`);
  console.log('');

  const stores = await registry.listStores();
  const rows = [];

  for (const store of stores) {
    if (store.db_status !== 'ready') {
      rows.push({
        id: store.id,
        store_code: store.store_code,
        db_name: store.db_name,
        status: store.status,
        db_status: store.db_status,
        tables: '-',
        products: '-',
        issues: store.db_error || 'not provisioned',
      });
      continue;
    }

    const inspection = await inspectStore(store);
    rows.push({
      id: store.id,
      store_code: store.store_code,
      db_name: store.db_name,
      status: store.status,
      db_status: inspection.ok ? 'ready' : 'BROKEN',
      tables: inspection.counts ? Object.keys(inspection.counts).length : 0,
      products: inspection.counts ? inspection.counts.products : '-',
      issues: inspection.issues.join('; ') || '',
    });

    if (fix && inspection.ok) {
      await registry.execute(
        "UPDATE stores SET db_status = 'ready', db_error = NULL WHERE id = ? AND db_status <> 'ready'",
        [store.id]
      );
      registry.invalidateStore(store);
    }
  }

  console.table(rows);

  const broken = rows.filter((row) => row.db_status === 'BROKEN' || row.db_status === 'failed');
  if (broken.length) {
    console.log('');
    console.log(`${broken.length} store(s) need attention.`);
    process.exitCode = 1;
  }

  console.log('');
  console.log('Pool manager:');
  console.log(JSON.stringify(storePools.stats(), null, 2));
}

main()
  .catch((error) => {
    console.error('Status check failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await registry.close().catch(() => {});
    await storePools.closeAll().catch(() => {});
  });
