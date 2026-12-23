// FRESH bulk upload engine — year-wise, all 3 PDF types, fully store-scoped.
// Reuses the SAME parser + insert + status-linking logic as the live controllers
// (insertInvoiceRecord, checkAndUpdateCreditNoteStatus, processBillsAndUpdateStatuses,
// reconcileClearedStatuses) so bulk data behaves identically to UI uploads.
//
// Order matters: Invoices -> CRDR -> ROSReceipts, then a final status reconcile
// so every bill that appeared in ANY receipt gets cleared correctly.
//
// Usage via year wrappers: node scripts/bulkUploadFRESH2025.js [folder]
//   folder optional - defaults to ../../newemail/<year>  (override with argv[2] or FRESH_DIR)
// Env: STORE_ID (default 1 = R3309), CONCURRENCY (default 2)

process.env.BULK_QUIET = process.env.BULK_QUIET ?? '1'; // must precede controller requires

const fs = require('fs').promises;
const path = require('path');
const db = require('../config/database');
const InvoiceParser = require('../utils/invoiceParser');
const CreditNoteParser = require('../utils/creditNoteParser');
const { parseRosReceiptPDFFromBuffer } = require('../utils/rosReceiptParser');
const { insertInvoiceRecord } = require('../controllers/invoiceController');
const { checkAndUpdateCreditNoteStatus } = require('../controllers/creditNoteController');
const { processBillsAndUpdateStatuses, reconcileClearedStatuses } = require('../controllers/rosReceiptController');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- per-type folder resolution (tolerant of naming) ----------
function resolveTypeDir(baseDir, keywords) {
  return fs.readdir(baseDir).then(entries => {
    const match = entries.find(e =>
      keywords.some(k => e.toLowerCase().includes(k))
    );
    return match ? path.join(baseDir, match) : null;
  }).catch(() => null);
}

async function listPdfs(dir) {
  if (!dir) return [];
  const entries = await fs.readdir(dir);
  return entries
    .filter(f => f.toLowerCase().endsWith('.pdf'))
    .map(f => path.join(dir, f));
}

// ---------- processors: each returns {success} | {success:false, skipped|error} ----------

async function processInvoiceFile(filePath, storeId) {
  const buffer = await fs.readFile(filePath);
  const parser = new InvoiceParser();
  const parsed = await parser.parseFromBuffer(buffer, path.basename(filePath));

  if (!parsed.success || !parsed.invoices || parsed.invoices.length === 0) {
    return { success: false, error: parsed.error || 'No invoices found in PDF' };
  }

  const fileName = path.basename(filePath);
  let inserted = 0, skipped = 0;
  const failures = [];

  for (const inv of parsed.invoices) {
    try {
      if (
        !inv || typeof inv.invoiceNo !== 'string' || !inv.invoiceNo.trim() ||
        !inv.invoiceDate || isNaN(new Date(inv.invoiceDate).getTime()) ||
        typeof inv.store !== 'string' || !inv.store.trim() ||
        typeof inv.totalAmount !== 'number' ||
        !Array.isArray(inv.items) || inv.items.length === 0
      ) {
        throw new Error('Invalid invoice data: missing required fields');
      }
      for (const item of inv.items) {
        if (
          typeof item.slNo !== 'number' ||
          typeof item.itemCode !== 'string' || !item.itemCode.trim() ||
          typeof item.itemName !== 'string' || !item.itemName.trim() ||
          typeof item.hsnCode !== 'string' || !item.hsnCode.trim() ||
          typeof item.qty !== 'number' || item.qty <= 0 ||
          typeof item.uom !== 'string' || !item.uom.trim() ||
          typeof item.rate !== 'number' || item.rate <= 0 ||
          typeof item.total !== 'number' || item.total <= 0
        ) {
          throw new Error(`Invalid item data for ${item.itemCode || 'unknown'}`);
        }
      }

      const [existing] = await db.execute(
        'SELECT id FROM invoices WHERE invoice_number = ? AND store_id = ?',
        [inv.invoiceNo, storeId]
      );
      if (existing.length > 0) { skipped++; continue; }

      await insertInvoiceRecord(inv, storeId, fileName);
      inserted++;
    } catch (e) {
      failures.push(`${inv?.invoiceNo || '?'}: ${e.message}`);
    }
  }

  if (inserted === 0 && failures.length === 0) {
    return { success: false, skipped: true, reason: 'all invoices already exist' };
  }
  if (inserted === 0) {
    return { success: false, error: failures.join('; ') };
  }
  return { success: true, inserted, skipped, partialFailures: failures };
}

async function processCreditNoteFile(filePath, storeId) {
  const buffer = await fs.readFile(filePath);
  const parser = new CreditNoteParser();
  const parsed = await parser.parseFromBuffer(buffer, path.basename(filePath));

  if (!parsed.success || !parsed.creditNotes || parsed.creditNotes.length === 0) {
    return { success: false, error: parsed.error || 'No credit notes found in PDF' };
  }

  const fileName = path.basename(filePath);
  let inserted = 0, skipped = 0;
  const failures = [];

  for (const cn of parsed.creditNotes) {
    try {
      if (!cn.creditNoteNumber || !cn.date || !Array.isArray(cn.items) || cn.items.length === 0) {
        throw new Error('Missing credit note number/date/items');
      }
      const returnDate = cn.returnDate || cn.date;

      const [existing] = await db.execute(
        `SELECT id FROM credit_notes
         WHERE credit_note_number = ? AND date = ? AND store_id = ?
           AND DATE(COALESCE(return_date, date)) = ?`,
        [cn.creditNoteNumber, cn.date, storeId, returnDate]
      );
      if (existing.length > 0) { skipped++; continue; }

      const receiverName = typeof cn.receiver === 'string' ? cn.receiver
        : (cn.receiver?.name || 'Unknown');
      const receiverGstin = typeof cn.receiver === 'object' ? (cn.receiver?.gstin || 'Unknown') : 'Unknown';

      const [result] = await db.execute(`
        INSERT INTO credit_notes (
          credit_note_number, date, return_date, receiver_name, receiver_gstin,
          reason, total_items, gross_value, net_value,
          file_name, original_name, cloudinary_url, cloudinary_public_id,
          items, created_at, store_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NOW(), ?)
      `, [
        cn.creditNoteNumber,
        cn.date,
        returnDate,
        receiverName,
        receiverGstin,
        cn.reason || 'EXPIRED GOODS',
        cn.totalItems || cn.items.length,
        cn.totals?.grossValue || 0,
        cn.totals?.netValue || 0,
        fileName,
        fileName,
        JSON.stringify(cn.items || []),
        storeId
      ]);

      // Reverse ROS check skipped in bulk - final reconcileClearedStatuses covers it
      if (!process.env.BULK_QUIET) {
        await checkAndUpdateCreditNoteStatus(result.insertId, cn.creditNoteNumber, storeId);
      }
      inserted++;
    } catch (e) {
      failures.push(`${cn?.creditNoteNumber || '?'}: ${e.message}`);
    }
  }

  if (inserted === 0 && failures.length === 0) {
    return { success: false, skipped: true, reason: 'all credit notes already exist' };
  }
  if (inserted === 0) {
    return { success: false, error: failures.join('; ') };
  }
  return { success: true, inserted, skipped, partialFailures: failures };
}

async function processRosFile(filePath, storeId) {
  const buffer = await fs.readFile(filePath);
  const parsed = await parseRosReceiptPDFFromBuffer(buffer);

  if (!parsed.success || !parsed.data) {
    return { success: false, error: parsed.error || 'Failed to parse ROS receipt' };
  }

  const data = parsed.data;
  const fileName = path.basename(filePath);

  const [existing] = await db.execute(
    'SELECT id FROM ros_receipts WHERE receipt_number = ? AND store_id = ?',
    [data.receipt_number, storeId]
  );
  if (existing.length > 0) {
    return { success: false, skipped: true, reason: 'receipt already exists' };
  }

  const [result] = await db.execute(`
    INSERT INTO ros_receipts (
      receipt_number, receipt_date, received_from, total_amount,
      payment_method, bills, file_name, original_name,
      cloudinary_url, cloudinary_public_id, store_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
  `, [
    data.receipt_number,
    data.receipt_date,
    data.received_from,
    data.total_amount,
    data.payment_method,
    JSON.stringify(data.bills || []),
    fileName,
    fileName,
    storeId
  ]);

  await processBillsAndUpdateStatuses(result.insertId, data.bills || []);
  return { success: true, receiptNumber: data.receipt_number, bills: (data.bills || []).length };
}

// ---------- concurrency runner ----------

async function runPool(files, worker, concurrency, label, stats) {
  let index = 0;
  const workerFn = async () => {
    while (index < files.length) {
      const i = index++;
      const file = files[i];
      try {
        const r = await worker(file);
        stats.processed++;
        if (r.success) {
          stats.ok++;
          const extra = r.inserted ? ` (+${r.inserted} new, ${r.skipped || 0} dup)` : (r.bills ? ` (${r.bills} bills)` : '');
          if (r.partialFailures?.length) {
            stats.warnings.push(...r.partialFailures.map(f => `${path.basename(file)}: ${f}`));
          }
          if (stats.ok % 10 === 0 || stats.processed === files.length) {
            console.log(`  [${label}] ${stats.processed}/${files.length} — ok:${stats.ok} dup:${stats.skipped} fail:${stats.failed}${extra}`);
          }
        } else if (r.skipped) {
          stats.skipped++;
          if (stats.processed % 10 === 0 || stats.processed === files.length) {
            console.log(`  [${label}] ${stats.processed}/${files.length} — ok:${stats.ok} dup:${stats.skipped} fail:${stats.failed}`);
          }
        } else {
          stats.failed++;
          stats.errors.push({ file: path.basename(file), error: r.error || 'unknown' });
          console.log(`  [${label}] FAIL ${path.basename(file)} - ${r.error}`);
        }
      } catch (e) {
        stats.processed++;
        stats.failed++;
        stats.errors.push({ file: path.basename(file), error: e.message });
        console.log(`  [${label}] FAIL ${path.basename(file)} - ${e.message}`);
      }
      await sleep(25);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, workerFn));
}

// ---------- main ----------

async function freshBulkUpload({ year, baseDir, storeId, concurrency }) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`FRESH BULK UPLOAD — year=${year} store_id=${storeId}`);
  console.log(`Base dir: ${baseDir}`);
  console.log(`${'='.repeat(60)}\n`);

  const invDir = await resolveTypeDir(baseDir, ['invoice']);
  const cnDir = await resolveTypeDir(baseDir, ['crdr', 'credit']);
  const rosDir = await resolveTypeDir(baseDir, ['ros']);

  const invoiceFiles = await listPdfs(invDir);
  const cnFiles = await listPdfs(cnDir);
  const rosFiles = await listPdfs(rosDir);

  console.log(`Found: ${invoiceFiles.length} invoices, ${cnFiles.length} credit notes, ${rosFiles.length} ROS receipts\n`);

  const phases = [
    { label: 'INVOICES', dir: invDir, files: invoiceFiles, worker: f => processInvoiceFile(f, storeId) },
    { label: 'CREDIT-NOTES', dir: cnDir, files: cnFiles, worker: f => processCreditNoteFile(f, storeId) },
    { label: 'ROS-RECEIPTS', dir: rosDir, files: rosFiles, worker: f => processRosFile(f, storeId) },
  ];

  const allErrors = [];
  const allWarnings = [];

  for (const phase of phases) {
    if (phase.files.length === 0) {
      console.log(`--- ${phase.label}: no files, skipping ---\n`);
      continue;
    }
    console.log(`--- ${phase.label}: ${phase.files.length} files ---`);
    const stats = { processed: 0, ok: 0, skipped: 0, failed: 0, errors: [], warnings: [] };
    await runPool(phase.files, phase.worker, concurrency, phase.label, stats);
    console.log(`    => ok:${stats.ok} dup:${stats.skipped} failed:${stats.failed}\n`);
    allErrors.push(...stats.errors.map(e => ({ type: phase.label, ...e })));
    allWarnings.push(...stats.warnings.map(w => ({ type: phase.label, warning: w })));
  }

  // Final reconcile: clear anything pending whose bill appeared in ANY receipt
  console.log('--- FINAL STATUS RECONCILE ---');
  const rec = await reconcileClearedStatuses(storeId);
  console.log(`    => ${rec.invoices} invoices, ${rec.creditNotes} credit notes marked cleared\n`);

  // Resync Tomorrow AI daily_sales from the freshly uploaded invoices/CNs.
  // Disable with FRESH_SYNC_AI=0. Idempotent - only unsynced/stale dates are rebuilt.
  let aiSync = null;
  if (process.env.FRESH_SYNC_AI !== '0') {
    console.log('--- TOMORROW AI DAILY SALES SYNC ---');
    try {
      const { fullHistoricalSync } = require('../controllers/tomorrowAIController');
      const mockReq = { user: { store_id: storeId }, body: {} };
      const mockRes = {
        json: (payload) => { aiSync = payload; console.log('    sync result:', JSON.stringify(payload).slice(0, 300)); },
        status: (code) => ({ json: (payload) => { aiSync = { statusCode: code, ...payload }; console.log('    sync result:', JSON.stringify(payload).slice(0, 300)); } }),
      };
      await fullHistoricalSync(mockReq, mockRes);
      console.log('');
    } catch (e) {
      console.log(`    !! Tomorrow AI sync failed (non-fatal): ${e.message}\n`);
      aiSync = { error: e.message };
    }
  }

  const summary = {
    timestamp: new Date().toISOString(),
    year,
    storeId,
    baseDir,
    invoices: invoiceFiles.length,
    creditNotes: cnFiles.length,
    rosReceipts: rosFiles.length,
    errors: allErrors,
    warnings: allWarnings.slice(0, 500),
    reconciled: rec,
    tomorrowAiSync: aiSync,
  };

  const logPath = path.join(__dirname, `fresh_upload_${year}_store${storeId}_${Date.now()}.json`);
  await fs.writeFile(logPath, JSON.stringify(summary, null, 2));
  console.log(`Log saved: ${logPath}`);

  if (allErrors.length > 0) {
    console.log(`\n!! ${allErrors.length} file(s) failed — see log`);
  }
  return summary;
}

module.exports = { freshBulkUpload };
