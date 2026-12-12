// Repass ROS receipts after parser fixes (wrapped bill serials, "Date" suffix
// on receipt numbers). For every ros_receipts row of a store:
//   1. download the PDF from Cloudinary and re-parse it
//   2. remove cleared_items + stale auto-created invoices/CNs whose bill
//      numbers no longer appear in the corrected bills
//   3. update the receipt row (number/date/amount/bills JSON)
//   4. re-run processBillsAndUpdateStatuses to re-match / re-create docs
// Finally reconciles + verifies cleared statuses across ALL receipts.
//
// Usage: node scripts/repassRosReceipts.js [storeId] [--dry-run] [--receipt=BHW/..]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const { parseRosReceiptPDFFromBuffer, parseRosReceiptPDF } = require('../utils/rosReceiptParser');
const { downloadFileFromCloudinary } = require('../utils/cloudinary');
const {
  processBillsAndUpdateStatuses,
  reconcileClearedStatuses,
} = require('../controllers/rosReceiptController');

const storeId = parseInt(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '1', 10);
const DRY = process.argv.includes('--dry-run');
const onlyReceipt = (process.argv.find(a => a.startsWith('--receipt=')) || '').split('=')[1] || null;

// Bulk-uploaded receipts have no cloudinary_public_id - their PDFs live in
// BULKPDFS/<year>/ROSReceipts or downloadFRESH2/downloads/<year>/ROSReceipts.
// Index local files once: filename -> absolute path.
const localIndex = new Map();
function indexLocalPdfs() {
  const roots = [
    path.join(__dirname, '..', 'BULKPDFS'),
    path.join(__dirname, '..', 'downloadFRESH2', 'downloads'),
  ];
  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.pdf$/i.test(e.name) && !localIndex.has(e.name)) localIndex.set(e.name, p);
    }
  };
  roots.forEach(r => walk(r, 0));
}

const normBills = (bills) => (Array.isArray(bills) ? bills : [])
  .map(b => ({
    doc_type: String(b.doc_type || '').toUpperCase(),
    bill_date: b.bill_date || null,
    bill_number: typeof b.bill_number === 'string' ? b.bill_number.trim() : '',
    amount: Number(b.amount) || 0,
    dr_cr: b.dr_cr || null,
  }))
  .filter(b => b.bill_number);

const numsOf = (bills, type) => new Set(bills.filter(b => b.doc_type === type).map(b => b.bill_number));

async function main() {
  let q = 'SELECT id, receipt_number, receipt_date, received_from, total_amount, payment_method, bills, cloudinary_public_id, file_name FROM ros_receipts WHERE store_id = ?';
  const params = [storeId];
  if (onlyReceipt) { q += ' AND receipt_number = ?'; params.push(onlyReceipt); }
  q += ' ORDER BY id';
  const [receipts] = await db.execute(q, params);
  console.log(`Repass: ${receipts.length} receipts for store ${storeId}${DRY ? ' (DRY RUN)' : ''}`);

  indexLocalPdfs();
  console.log(`Local PDF index: ${localIndex.size} files`);

  let ok = 0, skipped = 0, failed = 0;
  const changes = [];

  for (const r of receipts) {
    const oldBills = normBills(typeof r.bills === 'string' ? JSON.parse(r.bills) : r.bills);
    try {
      let parsed = null;
      if (r.cloudinary_public_id) {
        const buf = await downloadFileFromCloudinary(r.cloudinary_public_id);
        parsed = await parseRosReceiptPDFFromBuffer(buf);
      } else {
        const localPath = r.file_name && localIndex.get(r.file_name);
        if (!localPath) { console.log(`SKIP ${r.receipt_number}: no cloudinary_public_id and no local file ${r.file_name}`); skipped++; continue; }
        parsed = await parseRosReceiptPDF(localPath);
      }
      if (!parsed.success) { console.log(`FAIL ${r.receipt_number}: parse - ${parsed.error}`); failed++; continue; }
      if (!parsed.success) { console.log(`FAIL ${r.receipt_number}: parse - ${parsed.error}`); failed++; continue; }
      const d = parsed.data;
      const newBills = normBills(d.bills);

      const oldSR = numsOf(oldBills, 'SR'), newSR = numsOf(newBills, 'SR');
      const oldCN = numsOf(oldBills, 'CN'), newCN = numsOf(newBills, 'CN');
      const staleSR = [...oldSR].filter(n => !newSR.has(n));
      const staleCN = [...oldCN].filter(n => !newCN.has(n));
      const numChanged = d.receipt_number !== r.receipt_number;

      if (!staleSR.length && !staleCN.length && !numChanged && oldBills.length === newBills.length) {
        ok++; continue; // identical - nothing to do
      }
      changes.push({ id: r.id, receipt: r.receipt_number, newReceipt: d.receipt_number, staleSR, staleCN, oldCount: oldBills.length, newCount: newBills.length });
      console.log(`${DRY ? '[DRY] ' : ''}FIX ${r.receipt_number} -> ${d.receipt_number} | bills ${oldBills.length}->${newBills.length} | stale SR:${staleSR.length} CN:${staleCN.length}`);
      if (DRY) { ok++; continue; }

      // No cross-connection transaction possible (processBills uses the pool);
      // steps are ordered so a mid-failure stays recoverable on re-run.
      // 1. delete stale auto-created docs (only those provably created from
      //    THIS receipt: invoices.file_reference / CNs.file_name = receipt no,
      //    CNs reason='ROS RECEIPT')
      if (staleSR.length) {
        const ph = staleSR.map(() => '?').join(',');
        const [inv] = await db.execute(
          `SELECT id FROM invoices WHERE store_id = ? AND invoice_number IN (${ph}) AND file_reference = ?`,
          [storeId, ...staleSR, r.receipt_number]
        );
        if (inv.length) {
          const ids = inv.map(x => x.id);
          const iph = ids.map(() => '?').join(',');
          await db.execute(`DELETE FROM ros_receipt_cleared_items WHERE item_type = 'invoice' AND item_id IN (${iph})`, ids);
          await db.execute(`DELETE FROM invoices WHERE id IN (${iph}) AND store_id = ?`, [...ids, storeId]);
          console.log(`  deleted ${inv.length} stale auto-created invoice(s)`);
        }
      }
      if (staleCN.length) {
        const ph = staleCN.map(() => '?').join(',');
        const [cns] = await db.execute(
          `SELECT id FROM credit_notes WHERE store_id = ? AND credit_note_number IN (${ph}) AND reason = 'ROS RECEIPT' AND file_name = ?`,
          [storeId, ...staleCN, r.receipt_number]
        );
        if (cns.length) {
          const ids = cns.map(x => x.id);
          const iph = ids.map(() => '?').join(',');
          await db.execute(`DELETE FROM ros_receipt_cleared_items WHERE item_type = 'credit_note' AND item_id IN (${iph})`, ids);
          await db.execute(`DELETE FROM credit_notes WHERE id IN (${iph}) AND store_id = ?`, [...ids, storeId]);
          console.log(`  deleted ${cns.length} stale auto-created credit note(s)`);
        }
      }

      // 2. drop this receipt's cleared_items before reprocessing
      await db.execute('DELETE FROM ros_receipt_cleared_items WHERE ros_receipt_id = ? AND store_id = ?', [r.id, storeId]);

      // 3. update receipt row (guard receipt_number uniqueness)
      let newNum = d.receipt_number;
      if (numChanged) {
        const [dup] = await db.execute('SELECT id FROM ros_receipts WHERE store_id = ? AND receipt_number = ? AND id <> ?', [storeId, newNum, r.id]);
        if (dup.length) { console.log(`  WARN receipt_number ${newNum} already exists - keeping old`); newNum = r.receipt_number; }
      }
      await db.execute(
        `UPDATE ros_receipts SET receipt_number = ?, receipt_date = ?, received_from = ?, total_amount = ?, payment_method = ?, bills = ? WHERE id = ? AND store_id = ?`,
        [newNum, d.receipt_date || r.receipt_date, d.received_from || r.received_from, d.total_amount || r.total_amount, d.payment_method || r.payment_method, JSON.stringify(newBills), r.id, storeId]
      );

      // 4. re-match / re-create docs from corrected bills
      await processBillsAndUpdateStatuses(r.id, newBills);
      ok++;
    } catch (e) {
      console.log(`FAIL ${r.receipt_number}: ${e.message}`);
      failed++;
    }
  }

  console.log(`\nRepass done: ${ok} ok, ${skipped} skipped, ${failed} failed, ${changes.length} receipts changed`);
  if (changes.length) require('fs').writeFileSync(`scripts/repass_ros_${storeId}_${Date.now()}.json`, JSON.stringify(changes, null, 2));

  if (!DRY) {
    const rec = await reconcileClearedStatuses(storeId);
    console.log(`Reconcile: ${rec.invoices} invoices, ${rec.creditNotes} credit notes cleared`);
    await verifyClearedStatuses(storeId);
  }
  process.exit(0);
}

// Inverse of reconcile: any invoice/CN marked 'cleared' whose number appears
// in NO receipt bill of this store is set back to 'pending' (bad parses used
// to clear the wrong docs).
async function verifyClearedStatuses(storeId) {
  const [receipts] = await db.execute(
    'SELECT id, bills FROM ros_receipts WHERE store_id = ?', [storeId]);
  const serialKeyOf = (no) => {
    const m = String(no || '').match(/^([A-Za-z]+).*?(\d{4,})\s*$/);
    return m ? `${m[1].toUpperCase()}:${m[2]}` : null;
  };
  const idx = { SR: { exact: new Map(), serial: new Map() }, CN: { exact: new Map(), serial: new Map() } };
  const put = (t, no, info) => {
    idx[t].exact.set(no, info);
    const sk = serialKeyOf(no); if (sk && !idx[t].serial.has(sk)) idx[t].serial.set(sk, info);
  };
  for (const r of receipts) {
    let bills; try { bills = typeof r.bills === 'string' ? JSON.parse(r.bills) : r.bills; } catch { continue; }
    if (!Array.isArray(bills)) continue;
    for (const b of bills) {
      const t = String(b?.doc_type || '').toUpperCase();
      const no = typeof b?.bill_number === 'string' ? b.bill_number.trim() : '';
      const amt = Number(b?.amount);
      if (!no || (t !== 'SR' && t !== 'CN')) continue;
      put(t, no, { amount: Number.isFinite(amt) && amt > 0 && amt < 10000000 ? amt : 0, receiptId: r.id });
    }
  }
  let resetInv = 0, resetCN = 0, healed = 0;
  for (const [table, col, type] of [['invoices', 'invoice_number', 'SR'], ['credit_notes', 'credit_note_number', 'CN']]) {
    const itemType = type === 'SR' ? 'invoice' : 'credit_note';
    const [rows] = await db.execute(`SELECT id, ${col} AS num FROM ${table} WHERE store_id = ? AND status = 'cleared'`, [storeId]);
    for (const row of rows) {
      const sk = serialKeyOf(row.num);
      const info = idx[type].exact.get(row.num) || (sk ? idx[type].serial.get(sk) : null);
      if (!info) {
        await db.execute(`UPDATE ${table} SET status = 'pending' WHERE id = ? AND store_id = ?`, [row.id, storeId]);
        await db.execute(`DELETE FROM ros_receipt_cleared_items WHERE item_type = ? AND item_id = ? AND store_id = ?`,
          [itemType, row.id, storeId]);
        if (type === 'SR') resetInv++; else resetCN++;
        continue;
      }
      // Legit clear - make sure the cleared_items audit row exists
      const [ex] = await db.execute(
        `SELECT id FROM ros_receipt_cleared_items WHERE ros_receipt_id = ? AND item_type = ? AND item_id = ? AND store_id = ?`,
        [info.receiptId, itemType, row.id, storeId]);
      if (!ex.length) {
        await db.execute(
          `INSERT INTO ros_receipt_cleared_items (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) VALUES (?, ?, ?, ?, ?, ?)`,
          [info.receiptId, itemType, row.id, row.num, info.amount, storeId]);
        healed++;
      }
    }
  }
  console.log(`Verify: reset ${resetInv} invoices, ${resetCN} credit notes to pending; healed ${healed} cleared_items rows`);
}

main().catch(e => { console.error(e); process.exit(1); });
