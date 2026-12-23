#!/usr/bin/env node
// File: backend/scripts/bootstrap-registry.js
//
// One-time control-plane bootstrap.
//
//   node scripts/bootstrap-registry.js            # dry run (default)
//   node scripts/bootstrap-registry.js --apply    # create registry + import stores/users
//
// Safe to re-run: every write is an upsert. It never touches business tables.

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const APPLY = process.argv.includes('--apply');
const ADOPT_LEGACY = !process.argv.includes('--no-adopt-legacy');

const LEGACY_DB = process.env.DB_NAME || 'monginis_db';
const REGISTRY_DB = process.env.DB_REGISTRY_NAME || 'bakery_registry';
const DB_PREFIX = process.env.DB_PREFIX || 'bakery_store_';

const ROLE_MAP = { staff: 'store_manager', admin: 'super_admin' };

function adminConfig(database) {
  const ssl = process.env.NODE_ENV === 'production' || (process.env.DB_HOST || '').includes('aivencloud.com')
    ? { rejectUnauthorized: false }
    : false;
  return {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'pass123',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    database,
    multipleStatements: true,
    ssl,
    connectTimeout: 20000,
  };
}

function dbNameFor(code) {
  return `${DB_PREFIX}${String(code).trim().toLowerCase().replace(/-/g, '_')}`;
}

async function main() {
  console.log('='.repeat(72));
  console.log('Registry bootstrap');
  console.log('='.repeat(72));
  console.log(`Mode          : ${APPLY ? 'APPLY' : 'DRY RUN (pass --apply to write)'}`);
  console.log(`Server        : ${process.env.DB_HOST}:${process.env.DB_PORT}`);
  console.log(`Legacy DB     : ${LEGACY_DB}`);
  console.log(`Registry DB   : ${REGISTRY_DB}`);
  console.log(`Store prefix  : ${DB_PREFIX}`);
  console.log('');

  const legacy = await mysql.createConnection(adminConfig(LEGACY_DB));

  try {
    const [stores] = await legacy.query('SELECT * FROM stores ORDER BY id');
    const [users] = await legacy.query(
      'SELECT id, username, store_id, role, password, created_at FROM users ORDER BY id'
    );

    console.log(`Found ${stores.length} store(s) and ${users.length} user(s) in ${LEGACY_DB}.`);
    console.log('');
    console.log('Store mapping:');
    const plan = stores.map((store) => ({
      id: store.id,
      code: store.store_code,
      name: store.store_name || store.store_code,
      status: store.status || 'active',
      dbName: ADOPT_LEGACY && Number(store.id) === 1 ? LEGACY_DB : dbNameFor(store.store_code),
      dbStatus: ADOPT_LEGACY && Number(store.id) === 1 ? 'ready' : 'pending',
    }));
    console.table(plan.map((row) => ({
      id: row.id,
      store_code: row.code,
      status: row.status,
      db_name: row.dbName,
      db_status: row.dbStatus,
    })));

    const unmappedUsers = users.filter(
      (user) => !plan.some((store) => Number(store.id) === Number(user.store_id))
    );
    if (unmappedUsers.length) {
      console.log('');
      console.log(`WARNING: ${unmappedUsers.length} user(s) reference a store that does not exist:`);
      console.table(unmappedUsers.map((u) => ({ id: u.id, username: u.username, store_id: u.store_id })));
    }

    if (!APPLY) {
      console.log('');
      console.log('Dry run complete. Re-run with --apply to create the registry and import this data.');
      return;
    }

    const admin = await mysql.createConnection(adminConfig(undefined));
    try {
      console.log('');
      console.log(`Creating database ${REGISTRY_DB}...`);
      await admin.query(
        `CREATE DATABASE IF NOT EXISTS \`${REGISTRY_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );

      const schemaPath = path.join(__dirname, '..', 'database', 'schema', 'registry_schema.sql');
      console.log('Applying registry schema...');
      await admin.query(fs.readFileSync(schemaPath, 'utf8'));

      console.log(`Importing ${plan.length} store(s) into the registry...`);
      for (const row of plan) {
        const source = stores.find((store) => Number(store.id) === Number(row.id)) || {};
        await admin.execute(
          `INSERT INTO \`${REGISTRY_DB}\`.stores
             (id, store_code, store_name, db_name, address, city, state, pincode,
              contact_person, contact_phone, contact_email,
              area_manager_id, regional_manager_id,
              status, db_status, provisioned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             store_code = VALUES(store_code),
             store_name = VALUES(store_name),
             db_name = VALUES(db_name),
             address = VALUES(address),
             city = VALUES(city),
             state = VALUES(state),
             pincode = VALUES(pincode),
             contact_person = VALUES(contact_person),
             contact_phone = VALUES(contact_phone),
             contact_email = VALUES(contact_email),
             status = VALUES(status),
             db_status = VALUES(db_status)`,
          [
            row.id,
            row.code,
            source.store_name || row.name,
            row.dbName,
            source.address ?? null,
            source.city ?? null,
            source.state ?? null,
            source.pincode ?? null,
            source.contact_person ?? null,
            source.contact_phone ?? null,
            source.contact_email ?? null,
            source.area_manager_id ?? null,
            source.regional_manager_id ?? null,
            row.status === 'active' ? 'active' : 'inactive',
            row.dbStatus,
            row.dbStatus === 'ready' ? new Date() : null,
          ]
        );
      }

      console.log(`Importing ${users.length} user(s)...`);
      for (const user of users) {
        const role = ROLE_MAP[user.role] || user.role || 'store_manager';
        const validRole = ['store_manager', 'area_manager', 'regional_manager', 'super_admin'].includes(role)
          ? role
          : 'store_manager';
        await admin.execute(
          `INSERT INTO \`${REGISTRY_DB}\`.users (id, username, password, role, store_id, is_active)
           VALUES (?, ?, ?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE
             password = VALUES(password),
             role = VALUES(role),
             store_id = VALUES(store_id),
             is_active = 1`,
          [user.id, user.username, user.password, validRole, user.store_id]
        );
      }

      const [[storeCount]] = await admin.query(`SELECT COUNT(*) AS n FROM \`${REGISTRY_DB}\`.stores`);
      const [[userCount]] = await admin.query(`SELECT COUNT(*) AS n FROM \`${REGISTRY_DB}\`.users`);
      console.log('');
      console.log(`Registry ready: ${storeCount.n} store(s), ${userCount.n} user(s).`);
      console.log('');
      console.log('Next steps:');
      console.log('  1. Set TENANCY_MODE=multi_db in backend/.env (and in Render).');
      console.log('  2. Provision the remaining stores: node scripts/provision-stores.js --csv database/stores.csv --apply');
      console.log('  3. Verify: node scripts/tenant-status.js');
    } finally {
      await admin.end().catch(() => {});
    }
  } finally {
    await legacy.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error('Bootstrap failed:', error.message);
  process.exitCode = 1;
});
