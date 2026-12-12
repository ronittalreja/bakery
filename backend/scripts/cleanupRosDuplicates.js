// Remove wrongly auto-created invoices/credit notes: ROS bills whose serial
// lost 1-3 digits in PDF parsing created near-duplicate docs (e.g. "CN/6100"
// when real "CN/61001" exists). For every auto-created doc, look for a REAL
// doc (has items / not 'ROS RECEIPT') with same series head, serial within
// ±3 digits, same date, amount within Rs.1. On match: transfer cleared_items
// to the real doc, mark it cleared, delete the bogus one.
//
// Usage: node scripts/cleanupRosDuplicates.js [storeId] [--dry-run]
require('dotenv').config();
const db = require('../config/database');

const storeId = parseInt(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '1', 10);
const DRY = process.argv.includes('--dry-run');

const toDateStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : String(v).slice(0, 10);
};

const related = (a, b) => {
  if (!a || !b) return false;
  return (a.startsWith(b) && a.length - b.length >= 1 && a.length - b.length <= 3)
      || (b.startsWith(a) && b.length - a.length >= 1 && b.length - a.length <= 3);
};

async function scan({ table, numCol, dateCol, amtCol, itemType, isAutoSql, isRealSql, label }) {
  const [autos] = await db.execute(
    `SELECT id, ${numCol} AS num, ${dateCol} AS doc_date, ${amtCol} AS doc_amt, status
     FROM ${table} WHERE store_id = ? AND (${isAutoSql})`, [storeId]);
  // Real CNs store GROSS in net_value/gross_value; the ROS bill amount is the
  // receivable (gross - sum(item.total * rtd%)). CNs may be split into several
  // rows per return date, so group by number and sum receivables.
  const isCN = table === 'credit_notes';
  const [rawCands] = isCN
    ? await db.execute(
        `SELECT id, ${numCol} AS num, ${dateCol} AS doc_date, gross_value, net_value, items, status
         FROM ${table} WHERE store_id = ? AND (${isRealSql})`, [storeId])
    : await db.execute(
        `SELECT id, ${numCol} AS num, ${dateCol} AS doc_date, ${amtCol} AS doc_amt, status
         FROM ${table} WHERE store_id = ? AND (${isRealSql})`, [storeId]);

  const cnReceivable = (c) => {
    const gross = Number(c.gross_value ?? c.net_value) || 0;
    const items = typeof c.items === 'string' ? JSON.parse(c.items || '[]') : (c.items || []);
    const loss = items.reduce((s, it) => s + (Number(it.total) || 0) * (Number(it.rtd) || 0) / 100, 0);
    return gross - loss;
  };

  const units = new Map();
  for (const c of rawCands) {
    const key = String(c.num || '');
    if (isCN) {
      if (!units.has(key)) units.set(key, { num: key, ids: [], doc_date: c.doc_date, amt: 0 });
      const u = units.get(key);
      u.ids.push(c.id);
      u.amt += cnReceivable(c);
    } else {
      units.set(`${key}|${c.id}`, { num: key, ids: [c.id], doc_date: c.doc_date, amt: Number(c.doc_amt) || 0 });
    }
  }
  const cands = [...units.values()];
  console.log(`${label}: ${autos.length} auto-created candidate(s) vs ${cands.length} real doc group(s)`);

  let removed = 0, transferred = 0, kept = 0;
  for (const d of autos) {
    const dm = String(d.num || '').match(/^(.*?)(\d+)$/);
    if (!dm) { kept++; continue; }
    const dd = toDateStr(d.doc_date), da = Number(d.doc_amt);
    const match = cands.find(e => {
      if (e.ids.includes(d.id)) return false;
      const em = String(e.num || '').match(/^(.*?)(\d+)$/);
      if (!em || em[1] !== dm[1]) return false;
      if (!related(dm[2], em[2])) return false;
      const ed = toDateStr(e.doc_date);
      if (dd && ed && dd !== ed) return false;
      const ea = Number(e.amt);
      if (Number.isFinite(da) && da > 0 && Number.isFinite(ea) && ea > 0 && Math.abs(da - ea) > 1) return false;
      return true;
    });
    if (!match) { kept++; continue; }

    console.log(`${DRY ? '[DRY] ' : ''}REMOVE ${d.num} (id ${d.id}, ${d.doc_date}, ${d.doc_amt}) -> real ${match.num} (ids ${match.ids.join(',')})`);
    if (DRY) { removed++; continue; }

    // transfer audit rows to the group's head id, mark all split rows cleared,
    // delete bogus doc
    await db.execute(
      `UPDATE ros_receipt_cleared_items SET item_id = ? WHERE item_type = ? AND item_id = ? AND store_id = ?`,
      [match.ids[0], itemType, d.id, storeId]);
    await db.execute(`UPDATE ${table} SET status = 'cleared' WHERE id IN (${match.ids.map(() => '?').join(',')}) AND store_id = ?`, [...match.ids, storeId]);
    await db.execute(`DELETE FROM ${table} WHERE id = ? AND store_id = ?`, [d.id, storeId]);
    removed++; transferred++;
  }
  console.log(`${label}: removed ${removed}, transferred ${transferred}, kept ${kept}\n`);
  return removed;
}

async function main() {
  console.log(`Cleanup ROS duplicates — store ${storeId}${DRY ? ' (DRY RUN)' : ''}\n`);
  // auto-created invoices: no line items + file_reference holds a receipt no
  await scan({
    table: 'invoices', numCol: 'invoice_number', dateCol: 'invoice_date',
    amtCol: 'total_amount', itemType: 'invoice',
    isAutoSql: `file_reference IS NOT NULL AND file_reference != ''
      AND NOT EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = invoices.id)`,
    isRealSql: `EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = invoices.id)`,
    label: 'Invoices',
  });
  // auto-created CNs: reason='ROS RECEIPT' + empty items
  await scan({
    table: 'credit_notes', numCol: 'credit_note_number', dateCol: 'date',
    amtCol: 'net_value', itemType: 'credit_note',
    isAutoSql: `reason = 'ROS RECEIPT' AND COALESCE(JSON_LENGTH(items), 0) = 0`,
    isRealSql: `NOT (reason = 'ROS RECEIPT' AND COALESCE(JSON_LENGTH(items), 0) = 0)`,
    label: 'Credit notes',
  });
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
