// Consolidate tomorrow_ai ml_group_ids:
//   - groups with >= 2 products  -> serialized ids 001, 002, ...
//   - groups with 1 product      -> '0' (pending/unmapped)
//   - null/''                    -> '0'
// Updates product_master + daily_sales + predictions. FK checks off.
// Safe to re-run: reads whatever distinct ids currently exist (including
// __mig_* temps left by an interrupted serializeMLGroups run).

require('dotenv').config();
const db = require('../config/database');

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function main() {
  const conn = await db.getConnection();
  try {
    await conn.execute('SET FOREIGN_KEY_CHECKS = 0');

    const [groups] = await conn.execute(`
      SELECT ml_group_id, COUNT(*) AS cnt, MIN(id) AS first_id
      FROM tomorrow_ai_product_master
      WHERE ml_group_id IS NOT NULL AND ml_group_id != '' AND ml_group_id != '0'
      GROUP BY ml_group_id
      ORDER BY first_id ASC
    `);
    console.log(`Found ${groups.length} distinct group ids`);

    let serial = 1;
    const moves = groups.map((g, i) => ({
      old: g.ml_group_id,
      tmp: `__mg${i}`,
      final: g.cnt >= 2 ? String(serial++).padStart(3, '0') : '0',
      cnt: Number(g.cnt),
    }));
    const kept = moves.filter((m) => m.final !== '0').length;
    console.log(`Keeping ${kept} multi-product groups as serials; ${moves.length - kept} single-product groups -> '0'`);

    const tables = ['tomorrow_ai_product_master', 'tomorrow_ai_daily_sales', 'tomorrow_ai_predictions'];

    // Phase 1: every old id -> unique temp (avoids collisions with serial targets)
    for (const t of tables) {
      const caseExpr = moves.map((m) => `WHEN ${q(m.old)} THEN ${q(m.tmp)}`).join(' ');
      const inList = moves.map((m) => q(m.old)).join(',');
      const [r] = await conn.execute(
        `UPDATE ${t} SET ml_group_id = CASE ml_group_id ${caseExpr} END WHERE ml_group_id IN (${inList})`
      );
      console.log(`phase1 ${t}: ${r.affectedRows} rows`);
    }

    // Phase 2: temp -> final (serial or '0')
    for (const t of tables) {
      const caseExpr = moves.map((m) => `WHEN ${q(m.tmp)} THEN ${q(m.final)}`).join(' ');
      const inList = moves.map((m) => q(m.tmp)).join(',');
      const [r] = await conn.execute(
        `UPDATE ${t} SET ml_group_id = CASE ml_group_id ${caseExpr} END WHERE ml_group_id IN (${inList})`
      );
      console.log(`phase2 ${t}: ${r.affectedRows} rows`);
    }

    const [norm] = await conn.execute(
      `UPDATE tomorrow_ai_product_master SET ml_group_id = '0'
       WHERE ml_group_id IS NULL OR ml_group_id = ''`
    );
    console.log(`Normalized ${norm.affectedRows} null/empty group ids to '0'`);

    const [check] = await conn.execute(`
      SELECT ml_group_id, COUNT(*) AS cnt FROM tomorrow_ai_product_master
      GROUP BY ml_group_id ORDER BY cnt DESC, ml_group_id LIMIT 15
    `);
    console.log('Top groups:', check.map((r) => `${r.ml_group_id}:${r.cnt}`).join(' '));

    await conn.execute('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
