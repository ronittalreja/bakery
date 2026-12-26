const db = require('../config/database');

// Next Mongenie product id: P0001, P0002, ...
// Pass a connection when inside a transaction.
async function nextMongenieId(conn) {
  const q = conn || db;
  const [rows] = await q.execute(
    `SELECT mongenie_id FROM products
     WHERE mongenie_id IS NOT NULL
     ORDER BY LENGTH(mongenie_id) DESC, mongenie_id DESC
     LIMIT 1`
  );
  let n = 0;
  if (rows.length) {
    n = parseInt(String(rows[0].mongenie_id).replace(/\D/g, ''), 10) || 0;
  }
  return 'P' + String(n + 1).padStart(4, '0');
}

module.exports = { nextMongenieId };
