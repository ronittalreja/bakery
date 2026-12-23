#!/usr/bin/env node
// File: backend/scripts/migrate-store-data.js
//
// Move an existing store's data from the legacy shared database into its own
// dedicated database. This is optional: bootstrap-registry.js can simply
// "adopt" the legacy database as store 1's database.
//
//   node scripts/migrate-store-data.js --store R3309 --target bakery_store_r3309
//   node scripts/migrate-store-data.js --store R3309 --target bakery_store_r3309 --apply
//   node scripts/migrate-store-data.js --store R3309 --target bakery_store_r3309 --fresh --apply
//
// --fresh drops the target database first. Use only on a verified backup.

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: true });
process.env.TENANCY_MODE = 'multi_db';

const registry = require('../config/registry');
const storePools = require('../config/storePools');
const { openAdminConnection, ensureDatabase, applySchemaTemplate } = require('../services/provisioning');

const TABLES = [
  'products',
  'decorations',
  'stock_batches',
  'stock_adjustments',
  'sales',
  'sale_items',
  'returns',
  'expenses',
  'invoices',
  'invoice_items',
  'credit_notes',
  'ros_receipts',
  'ros_receipt_cleared_items',
  'tomorrow_ai_product_master',
  'tomorrow_ai_product_aliases',
  'tomorrow_ai_events',
  'tomorrow_ai_daily_sales',
  'tomorrow_ai_predictions',
  'tomorrow_ai_sync_log',
];

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}

async function columnsOf(conn, db, table) {
  const [rows] = await conn.query(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ? AND table_name = ?`,
    [db, table]
  );
  return rows.map((row) => row.name);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const fresh = process.argv.includes('--fresh');
  const storeCode = arg('store');
  const target = arg('target');
  const source = process.env.DB_NAME || 'defaultdb';

  if (!storeCode || !target) {
    console.error('Usage: node scripts/migrate-store-data.js --store R3309 --target bakery_store_r3309 [--apply] [--fresh]');
    process.exitCode = 1;
    return;
  }
  if (!/^[A-Za-z0-9_]+$/.test(target)) {
    console.error('Invalid target database name');
    process.exitCode = 1;
    return;
  }

  const store = await registry.getStoreByCode(storeCode, { fresh: true });
  if (!store) {
    console.error(`Store ${storeCode} is not in the registry. Run bootstrap-registry.js first.`);
    process.exitCode = 1;
    return;
  }

  console.log('='.repeat(72));
  console.log('Store data migration');
  console.log('='.repeat(72));
  console.log(`Mode    : ${apply ? 'APPLY' : 'DRY RUN (pass --apply to write)'}`);
  console.log(`Store   : ${store.store_code} (id=${store.id})`);
  console.log(`Source  : ${source}`);
  console.log(`Target  : ${target}`);
  console.log(`Fresh   : ${fresh ? 'yes (drops target database)' : 'no'}`);
  console.log('');

  const conn = await openAdminConnection(process.env.DB_REGISTRY_NAME || 'bakery_registry');
  try {
    if (fresh && apply) {
      console.log(`Dropping ${target}...`);
      await conn.query(`DROP DATABASE IF EXISTS \`${target}\``);
    }

    if (!apply) {
      for (const table of TABLES) {
        const [rows] = await conn.query(
          `SELECT COUNT(*) AS n FROM \`${source}\`.\`${table}\``
        ).catch(() => [[{ n: 'missing' }]]);
        console.log(`  ${table.padEnd(32)} ${rows[0].n}`);
      }
      console.log('');
      console.log('Dry run complete.');
      return;
    }

    await ensureDatabase(conn, target);
    await applySchemaTemplate(conn, target, store.id);

    await conn.query('SET FOREIGN_KEY_CHECKS = 0');

    const report = [];
    for (const table of TABLES) {
      const sourceColumns = await columnsOf(conn, source, table);
      const targetColumns = await columnsOf(conn, target, table);
      const usable = sourceColumns.filter((column) => targetColumns.includes(column));
      if (!usable.length) {
        report.push({ table, copied: 0, note: 'no matching columns' });
        continue;
      }

      const columnList = usable.map((column) => `\`${column}\``).join(', ');
      const selectList = usable
        .map((column) => (column === 'store_id' ? String(store.id) : `\`${column}\``))
        .join(', ');

      const [result] = await conn.query(
        `INSERT IGNORE INTO \`${target}\`.\`${table}\` (${columnList})
         SELECT ${selectList} FROM \`${source}\`.\`${table}\``
      );
      report.push({ table, copied: result.affectedRows });
      console.log(`  ${table.padEnd(32)} ${result.affectedRows} row(s)`);
    }

    await conn.query('SET FOREIGN_KEY_CHECKS = 1');

    const [meta] = await conn.query(
      `SELECT COUNT(*) AS n FROM \`${target}\`.store_meta WHERE meta_key = 'store_id' AND meta_value = ?`,
      [String(store.id)]
    );
    if (!meta[0].n) {
      await conn.query(
        `INSERT INTO \`${target}\`.store_meta (meta_key, meta_value) VALUES ('store_id', ?)
         ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)`,
        [String(store.id)]
      );
    }

    await registry.execute(
      `UPDATE stores SET db_name = ?, db_status = 'ready', status = 'active', db_error = NULL, provisioned_at = NOW() WHERE id = ?`,
      [target, store.id]
    );
    registry.invalidateStore(store);

    console.log('');
    console.log(`Migration complete. Registry now points ${store.store_code} at ${target}.`);
    console.table(report);
  } finally {
    await conn.end().catch(() => {});
  }
}

main()
  .catch((error) => {
    console.error('Migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await registry.close().catch(() => {});
    await storePools.closeAll().catch(() => {});
  });
