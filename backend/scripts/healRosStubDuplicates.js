// Heal exact-match ROS stub duplicates in credit_notes.
//
// A ROS receipt auto-creates a header-only stub (reason='ROS RECEIPT',
// total_items=0, no file) for every unmatched CN bill. When the real CN PDF
// arrived BEFORE the stub-delete fix existed, the dedupe key
// (number+date+return_date) missed — the stub's return_date comes from the
// ROS bill and differs from the PDF's — so the real doc inserted as a
// SEPARATE row and the stub survived. Result: two rows for one credit note.
//
// For every stub that has a real doc with the same credit_note_number +
// store_id: re-point ros_receipt_cleared_items audit rows to the real doc,
// mark the real doc(s) cleared, delete the stub.
// Stubs WITHOUT a real doc are left alone — they still await their PDF.
//
// Usage: node scripts/healRosStubDuplicates.js [storeId|all] [--dry-run]
//   storeId: numeric store id, or 'all' / omitted for every store with dupes.
require('dotenv').config();
const db = require('../config/database');

const arg = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all';
const DRY = process.argv.includes('--dry-run');
const storeId = arg === 'all' ? null : parseInt(arg, 10);

const toDateStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : String(v).slice(0, 10);
};

const STUB_SQL = `s.reason = 'ROS RECEIPT' AND COALESCE(s.total_items, 0) = 0`;
const REAL_SQL = `NOT (r.reason = 'ROS RECEIPT' AND COALESCE(r.total_items, 0) = 0)`;

async function healStore(sid) {
  const storeFilter = sid ? 'AND s.store_id = ?' : '';
  const params = sid ? [sid] : [];

  // group stubs -> real doc ids (a CN number can be split across rows)
  const [joined] = await db.execute(
    `SELECT s.id AS stub_id, s.credit_note_number AS num, s.store_id,
            DATE(COALESCE(s.return_date, s.date)) AS stub_ret,
            r.id AS real_id, DATE(COALESCE(r.return_date, r.date)) AS real_ret
     FROM credit_notes s
     JOIN credit_notes r
       ON r.store_id = s.store_id AND r.credit_note_number = s.credit_note_number
      AND ${REAL_SQL}
     WHERE ${STUB_SQL} ${storeFilter}`,
    params
  );

  const stubs = new Map(); // stub_id -> {num, store_id, stub_ret, reals:[{id,ret}]}
  for (const r of joined) {
    if (!stubs.has(r.stub_id)) {
      stubs.set(r.stub_id, { num: r.num, store_id: r.store_id, stub_ret: toDateStr(r.stub_ret), reals: [] });
    }
    stubs.get(r.stub_id).reals.push({ id: r.real_id, ret: toDateStr(r.real_ret) });
  }
  if (!stubs.size) return { storeId: sid, stubs: 0, healed: 0 };

  let healed = 0;
  for (const [stubId, s] of stubs) {
    // target = real doc whose return_date is closest to the stub's; ties -> lowest id
    const target = [...s.reals].sort((a, b) => {
      const da = a.ret && s.stub_ret ? Math.abs(new Date(a.ret) - new Date(s.stub_ret)) : Infinity;
      const db_ = b.ret && s.stub_ret ? Math.abs(new Date(b.ret) - new Date(s.stub_ret)) : Infinity;
      return da - db_ || a.id - b.id;
    })[0];

    console.log(`${DRY ? '[DRY] ' : ''}store ${s.store_id} ${s.num}: stub ${stubId} -> real ${target.id}${s.reals.length > 1 ? ` (+${s.reals.length - 1} split rows)` : ''}`);
    if (DRY) { healed++; continue; }

    // unique_cleared_item = (ros_receipt_id, item_type, item_id): re-point each
    // audit row to the real doc, or drop it when that receipt already links to
    // the real doc (the link is preserved either way).
    const [auditRows] = await db.execute(
      `SELECT id, ros_receipt_id FROM ros_receipt_cleared_items
       WHERE item_type = 'credit_note' AND item_id = ?`,
      [stubId]
    );
    for (const ar of auditRows) {
      const [conflict] = await db.execute(
        `SELECT id FROM ros_receipt_cleared_items
         WHERE ros_receipt_id = ? AND item_type = 'credit_note' AND item_id = ? AND id != ?`,
        [ar.ros_receipt_id, target.id, ar.id]
      );
      if (conflict.length) {
        await db.execute(`DELETE FROM ros_receipt_cleared_items WHERE id = ?`, [ar.id]);
      } else {
        await db.execute(`UPDATE ros_receipt_cleared_items SET item_id = ? WHERE id = ?`, [target.id, ar.id]);
      }
    }
    const realIds = [...new Set(s.reals.map(r => r.id))];
    await db.execute(
      `UPDATE credit_notes SET status = 'cleared' WHERE id IN (${realIds.map(() => '?').join(',')}) AND store_id = ?`,
      [...realIds, s.store_id]
    );
    await db.execute(`DELETE FROM credit_notes WHERE id = ? AND store_id = ?`, [stubId, s.store_id]);
    healed++;
  }
  return { storeId: sid, stubs: stubs.size, healed };
}

async function main() {
  console.log(`Heal ROS stub duplicates — ${storeId ? `store ${storeId}` : 'ALL stores'}${DRY ? ' (DRY RUN)' : ''}\n`);

  let storeIds;
  if (storeId) {
    storeIds = [storeId];
  } else {
    const [rows] = await db.execute(
      `SELECT DISTINCT s.store_id FROM credit_notes s
       JOIN credit_notes r ON r.store_id = s.store_id AND r.credit_note_number = s.credit_note_number
         AND ${REAL_SQL}
       WHERE ${STUB_SQL}`
    );
    storeIds = rows.map(r => r.store_id);
    console.log(`Stores with stub+real duplicates: ${storeIds.join(', ') || '(none)'}\n`);
  }

  let totalStubs = 0, totalHealed = 0;
  for (const sid of storeIds) {
    const r = await healStore(sid);
    totalStubs += r.stubs; totalHealed += r.healed;
    if (r.stubs) console.log(`  store ${sid}: ${r.healed}/${r.stubs} stub(s) healed\n`);
  }
  console.log(`${DRY ? 'Would heal' : 'Healed'} ${totalHealed} stub(s) across ${storeIds.length} store(s) (${totalStubs} candidates).`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
