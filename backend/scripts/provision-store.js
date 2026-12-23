#!/usr/bin/env node
// File: backend/scripts/provision-store.js
//
// Provision a single store database.
//
//   node scripts/provision-store.js --code R3311
//   node scripts/provision-store.js --code R3311 --apply
//   node scripts/provision-store.js --code R3311 --username r3311mgr --password 'S3cret!' --apply
//
// Without --apply this only prints the plan.

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: true });
process.env.TENANCY_MODE = 'multi_db';

const { provisionStore, storeDbNameFor } = require('../services/provisioning');
const registry = require('../config/registry');
const storePools = require('../config/storePools');

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const code = arg('code');
  if (!code) {
    console.error('Usage: node scripts/provision-store.js --code R3311 [--apply]');
    process.exitCode = 1;
    return;
  }

  const options = {
    storeCode: String(code),
    storeName: arg('name', String(code)),
    username: arg('username'),
    password: arg('password'),
    seedFrom: arg('seed-from'),
    seedCatalog: !process.argv.includes('--no-seed'),
    activate: !process.argv.includes('--inactive'),
  };

  const dbName = storeDbNameFor(options.storeCode);
  const existing = await registry.getStoreByCode(options.storeCode, { fresh: true });

  console.log('='.repeat(72));
  console.log('Store provisioning');
  console.log('='.repeat(72));
  console.log(`Mode        : ${apply ? 'APPLY' : 'DRY RUN (pass --apply to write)'}`);
  console.log(`Store code  : ${options.storeCode}`);
  console.log(`Database    : ${existing && existing.db_name ? existing.db_name : dbName}`);
  console.log(`Username    : ${options.username || options.storeCode}`);
  console.log(`Seed catalog: ${options.seedCatalog ? (options.seedFrom || process.env.PROVISION_SEED_STORE || 'R3309') : 'no'}`);
  console.log(`Existing    : ${existing ? `id=${existing.id}, db_status=${existing.db_status}` : 'none'}`);
  console.log('');

  if (!apply) {
    console.log('Dry run complete. Re-run with --apply to create the database.');
    return;
  }

  const result = await provisionStore({ ...options, requestedBy: 'cli' });
  console.log('');
  console.log(`Store ${options.storeCode}: ${result.created ? 'provisioned' : 'already provisioned'} (id=${result.store.id})`);

  if (result.seedReport && result.seedReport.length) {
    console.table(result.seedReport);
  }
  if (result.credentials) {
    console.log('');
    console.log('Generated credentials (store these in your password manager now):');
    console.log(`  username: ${result.credentials.username}`);
    console.log(`  password: ${result.credentials.password}`);
    console.log('  The user is flagged must_change_password=1.');
  }
}

main()
  .catch((error) => {
    console.error('Provisioning failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await registry.close().catch(() => {});
    await storePools.closeAll().catch(() => {});
  });
