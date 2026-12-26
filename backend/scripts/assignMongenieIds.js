// One-off: add products.mongenie_id (P0001, P0002, ...) and backfill
// existing rows in id order. Safe to re-run (only fills NULLs).

require('dotenv').config();
const db = require('../config/database');

async function main() {
  const conn = await db.getConnection();
  try {
    const [cols] = await conn.execute("SHOW COLUMNS FROM products LIKE 'mongenie_id'");
    if (!cols.length) {
      await conn.execute("ALTER TABLE products ADD COLUMN mongenie_id VARCHAR(12) NULL AFTER item_code");
      console.log('Added mongenie_id column');
    } else {
      console.log('mongenie_id column exists');
    }

    const [missing] = await conn.execute('SELECT COUNT(*) c FROM products WHERE mongenie_id IS NULL');
    console.log(`${missing[0].c} products missing mongenie_id`);

    if (missing[0].c > 0) {
      // Number NULL rows continuing after the current max
      const [maxRow] = await conn.execute(
        `SELECT mongenie_id FROM products WHERE mongenie_id IS NOT NULL
         ORDER BY LENGTH(mongenie_id) DESC, mongenie_id DESC LIMIT 1`
      );
      let next = 1;
      if (maxRow.length) next = (parseInt(String(maxRow[0].mongenie_id).replace(/\D/g, ''), 10) || 0) + 1;

      const [nullRows] = await conn.execute(
        'SELECT id FROM products WHERE mongenie_id IS NULL ORDER BY id'
      );
      for (const r of nullRows) {
        await conn.execute('UPDATE products SET mongenie_id = ? WHERE id = ?', [
          'P' + String(next++).padStart(4, '0'), r.id
        ]);
      }
      console.log(`Backfilled ${nullRows.length} products`);
    }

    try {
      await conn.execute('CREATE UNIQUE INDEX uq_products_mongenie_id ON products (mongenie_id)');
      console.log('Unique index created');
    } catch (e) {
      if (e.code === 'ER_DUP_KEYNAME') console.log('Unique index already exists');
      else throw e;
    }

    const [check] = await conn.execute(
      'SELECT mongenie_id, name FROM products ORDER BY mongenie_id LIMIT 3'
    );
    console.log('Sample:', check);
  } finally {
    conn.release();
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
