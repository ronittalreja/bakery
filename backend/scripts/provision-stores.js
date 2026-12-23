#!/usr/bin/env node
// File: backend/scripts/provision-stores.js
//
// Bulk store onboarding.
//
//   node scripts/provision-stores.js --csv database/stores.csv          # dry run
//   node scripts/provision-stores.js --csv database/stores.csv --apply  # provision
//   node scripts/provision-stores.js --codes R3311,R3312 --apply
//   node scripts/provision-stores.js --range R3311-R3370 --apply
//
// CSV format (header required):
//   store_code,store_name,username,password
//   R3311,R3311 Andheri,R3311,
//
// Empty username defaults to the store code. Empty password is generated and
// written to .provisioning/credentials-<timestamp>.csv (git-ignored).

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: true });
process.env.TENANCY_MODE = 'multi_db';

const { provisionMany, normalizeStoreCode, storeDbNameFor } = require('../services/provisioning');
const registry = require('../config/registry');
const storePools = require('../config/storePools');

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  if (!next || next.startsWith('--')) return true;
  return next;
}

function parseCsv(file) {
  const absolute = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  const text = fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'));
  if (!lines.length) return [];

  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const required = ['store_code'];
  for (const column of required) {
    if (!header.includes(column)) throw new Error(`CSV is missing required column "${column}"`);
  }

  return lines.slice(1).map((line) => {
    const values = line.split(',').map((value) => value.trim());
    const row = {};
    header.forEach((column, index) => { row[column] = values[index] || ''; });
    return {
      storeCode: normalizeStoreCode(row.store_code),
      storeName: row.store_name || normalizeStoreCode(row.store_code),
      username: row.username || normalizeStoreCode(row.store_code),
      password: row.password || undefined,
    };
  });
}

function parseRange(range) {
  const match = String(range).match(/^([A-Za-z]*)(\d+)-([A-Za-z]*)(\d+)$/);
  if (!match) throw new Error(`Invalid --range "${range}". Expected e.g. R3301-R3370`);
  const prefix = match[1] || match[3];
  const start = parseInt(match[2], 10);
  const end = parseInt(match[4], 10);
  if (end < start) throw new Error('Range end must be >= start');
  if (end - start + 1 > 500) throw new Error('Refusing to provision more than 500 stores in one run');
  const rows = [];
  for (let i = start; i <= end; i += 1) {
    rows.push({ storeCode: `${prefix}${i}`, storeName: `${prefix}${i}`, username: `${prefix}${i}` });
  }
  return rows;
}

function writeCredentials(results) {
  const credentials = results
    .filter((result) => result.ok && result.credentials)
    .map((result) => ({
      store_code: result.store.store_code,
      store_id: result.store.id,
      database: result.store.db_name,
      username: result.credentials.username,
      password: result.credentials.password,
    }));

  if (!credentials.length) return null;

  const dir = path.join(__dirname, '..', '.provisioning');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `credentials-${stamp}.csv`);
  const lines = ['store_code,store_id,database,username,password'];
  for (const row of credentials) {
    lines.push([row.store_code, row.store_id, row.database, row.username, row.password].join(','));
  }
  fs.writeFileSync(file, lines.join('\n'), { mode: 0o600 });
  return file;
}

async function main() {
  const apply = process.argv.includes('--apply');
  let rows = [];

  const csv = arg('csv');
  const codes = arg('codes');
  const range = arg('range');

  if (csv) rows = parseCsv(csv);
  else if (codes) rows = String(codes).split(',').map((code) => {
    const normalized = normalizeStoreCode(code);
    return { storeCode: normalized, storeName: normalized, username: normalized };
  });
  else if (range) rows = parseRange(range);

  if (!rows.length) {
    console.error('Nothing to do. Use --csv <file>, --codes A,B,C or --range R3301-R3370.');
    process.exitCode = 1;
    return;
  }

  console.log('='.repeat(72));
  console.log('Bulk store provisioning');
  console.log('='.repeat(72));
  console.log(`Mode   : ${apply ? 'APPLY' : 'DRY RUN (pass --apply to write)'}`);
  console.log(`Stores : ${rows.length}`);
  console.log('');

  console.table(rows.map((row) => ({
    store_code: row.storeCode,
    store_name: row.storeName,
    username: row.username,
    database: storeDbNameFor(row.storeCode),
  })));

  if (!apply) {
    console.log('Dry run complete. Re-run with --apply to provision.');
    return;
  }

  const results = await provisionMany(rows, {
    seedFrom: arg('seed-from'),
    seedCatalog: !process.argv.includes('--no-seed'),
    requestedBy: 'cli',
  });

  const ok = results.filter((result) => result.ok);
  const failed = results.filter((result) => !result.ok);
  const file = writeCredentials(results);

  console.log('');
  console.log(`Provisioned: ${ok.length}`);
  console.log(`Failed     : ${failed.length}`);
  if (file) console.log(`Credentials: ${file}`);
  if (failed.length) {
    console.log('');
    console.table(failed.map((result) => ({ store_code: result.storeCode, error: result.error })));
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error('Bulk provisioning failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await registry.close().catch(() => {});
    await storePools.closeAll().catch(() => {});
  });
