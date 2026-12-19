// One-off migration: move existing Cloudinary files into per-store folders.
// Old layout:  monginis/<type>/<file>
// New layout:  monginis/stores/<storeId>/<type>/<file>
// Only DB-linked files are moved (credit_notes, ros_receipts). Invoice PDFs in
// Cloudinary are unreferenced orphans (parsed then abandoned) — left as-is.
//
// Usage: node backend/scripts/migrateCloudinaryToStoreFolders.js [storeId]
// Default storeId = 1 (R3309 — all pre-multi-store data belongs to it).

require('dotenv').config();
const db = require('../config/database');
const { cloudinary } = require('../utils/cloudinary');

const STORE_ID = parseInt(process.argv[2] || '1', 10);

const TABLES = [
  { table: 'credit_notes', oldPrefix: 'monginis/credit-notes/', type: 'credit-notes' },
  { table: 'ros_receipts', oldPrefix: 'monginis/ros-receipts/', type: 'ros-receipts' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`Migrating Cloudinary files to monginis/stores/${STORE_ID}/...`);
  let moved = 0, skipped = 0, failed = 0;

  for (const { table, oldPrefix, type } of TABLES) {
    const [rows] = await db.execute(
      `SELECT id, cloudinary_public_id, cloudinary_url FROM ${table}
       WHERE store_id = ? AND cloudinary_public_id IS NOT NULL AND cloudinary_public_id LIKE ?`,
      [STORE_ID, `${oldPrefix}%`]
    );
    console.log(`${table}: ${rows.length} rows to check`);

    for (const row of rows) {
      const oldId = row.cloudinary_public_id;
      const fileName = oldId.slice(oldPrefix.length);
      const newId = `monginis/stores/${STORE_ID}/${type}/${fileName}`;

      if (oldId.startsWith(`monginis/stores/`)) { skipped++; continue; }

      try {
        const result = await cloudinary.uploader.rename(oldId, newId, { resource_type: 'raw' });
        if (result.error) throw new Error(JSON.stringify(result.error));

        const newUrl = cloudinary.url(newId, { resource_type: 'raw', secure: true });
        await db.execute(
          `UPDATE ${table} SET cloudinary_public_id = ?, cloudinary_url = ? WHERE id = ?`,
          [newId, newUrl, row.id]
        );
        moved++;
        console.log(`  moved ${oldId} -> ${newId}`);
        await sleep(200); // be gentle with Cloudinary API
      } catch (err) {
        failed++;
        console.error(`  FAILED ${oldId}: ${err.message}`);
      }
    }
  }

  console.log(`\nDone. moved=${moved} skipped=${skipped} failed=${failed}`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
