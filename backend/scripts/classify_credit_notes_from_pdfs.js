// Re-classify EXISTING credit_notes rows as GRM (expired goods) or GVN (everything else)
// using the source PDF text (Cloudinary URL, or a local PDF folder).
//
// Usage:
//   node scripts/classify_credit_notes_from_pdfs.js                      # dry run over all credit_notes
//   node scripts/classify_credit_notes_from_pdfs.js --apply              # write corrections to DB
//   node scripts/classify_credit_notes_from_pdfs.js --pdfs=./cn-pdfs     # also scan a local folder
//   node scripts/classify_credit_notes_from_pdfs.js --month=2025-03      # limit to one month
//   node scripts/classify_credit_notes_from_pdfs.js --store-id=1 --apply
//
// Classification rule:
//   - "expired goods" / expired / shelf life in note text -> return_type = 'GRM', reason = 'EXPIRED GOODS'
//   - anything else (short received, damaged, etc.)     -> return_type = 'GVN',  reason = sub-reason
//
// Only rows whose classification CHANGES are updated. Everything is logged to a CSV.

require('dotenv').config();
const fs = require('fs').promises;
const path = require('path');
const pdf = require('pdf-parse');
const db = require('../config/database');
const CreditNoteParser = require('../utils/creditNoteParser');
const { getFileUrl } = require('../utils/cloudinary');

const APPLY = process.argv.includes('--apply');
const pdfsArg = process.argv.find(a => a.startsWith('--pdfs='));
const PDFS_DIR = pdfsArg ? pdfsArg.split('=')[1] : null;
const monthArg = process.argv.find(a => a.startsWith('--month='));
const MONTH = monthArg ? monthArg.split('=')[1] : null;
const storeIdArg = process.argv.find(a => a.startsWith('--store-id='));
const STORE_ID = storeIdArg ? parseInt(storeIdArg.split('=')[1], 10) : null;

const parser = new CreditNoteParser();

// ---------- Classification ----------

// Returns { returnType: 'GRM' | 'GVN', reason: string }
function classifyNoteText(text) {
  const t = text.toLowerCase();

  // GRM = expired goods ONLY
  if (/expired\s*goods|expired\b|shelf[\s-]?life|grn\b/.test(t)) {
    return { returnType: 'GRM', reason: 'EXPIRED GOODS' };
  }

  // GVN = any other reason; capture the specific sub-reason
  if (/short[\s-]*(receive|receipt|delivered|supplied|quantity)/.test(t)) {
    return { returnType: 'GVN', reason: 'SHORT RECEIVED' };
  }
  if (/damag|break|crush|leak/.test(t)) {
    return { returnType: 'GVN', reason: 'DAMAGED GOODS' };
  }
  if (/wrong|incorrect|quality|defect/.test(t)) {
    return { returnType: 'GVN', reason: 'QUALITY / WRONG ITEM' };
  }

  return { returnType: 'GVN', reason: 'OTHER' };
}

// ---------- PDF text extraction ----------

async function pdfTextFromBuffer(buffer) {
  const data = await pdf(buffer);
  return data.text;
}

async function pdfTextFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  return pdfTextFromBuffer(buffer);
}

async function pdfTextFromFile(filePath) {
  if (/\.txt$/i.test(filePath)) return fs.readFile(filePath, 'utf8');
  return pdfTextFromBuffer(await fs.readFile(filePath));
}

// Build map: credit_note_number -> text (from local folder, matched by CN number in text)
async function buildLocalTextMap(dir) {
  const map = new Map(); // cnNumber -> array of section texts
  async function walk(d) {
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!/\.(pdf|txt)$/i.test(entry.name)) continue;
      try {
        const text = await pdfTextFromFile(full);
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
        const sections = parser.splitIntoMultipleCreditNotes(lines);
        for (const section of (sections.length ? sections : [lines])) {
          const cn = parser.extractCreditNoteNumber(section);
          if (cn.startsWith('CREDIT-')) continue;
          if (!map.has(cn)) map.set(cn, []);
          map.get(cn).push(section.join('\n'));
        }
      } catch (e) {
        console.warn(`  ! could not read ${full}: ${e.message}`);
      }
    }
  }
  await walk(dir);
  return map;
}

// ---------- DB ----------

async function ensureReturnTypeColumn() {
  const [cols] = await db.execute(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'credit_notes' AND COLUMN_NAME = 'return_type'`
  );
  if (cols.length === 0) {
    console.log('Adding return_type column to credit_notes...');
    await db.execute(`ALTER TABLE credit_notes ADD COLUMN return_type VARCHAR(10) NULL AFTER reason`);
  }
}

async function fetchCreditNotes() {
  let sql = `SELECT id, credit_note_number, date, return_date, reason, return_type, cloudinary_url, cloudinary_public_id
             FROM credit_notes`;
  const params = [];
  if (STORE_ID) { sql += ' AND store_id = ?'; params.push(STORE_ID); }
  if (MONTH) { sql += ' AND DATE_FORMAT(date, "%Y-%m") = ?'; params.push(MONTH); }
  sql += ' ORDER BY date';
  const [rows] = await db.execute(sql, params);
  return rows;
}

// A DB row maps to one return-date split of a credit note; the PDF classifies the whole
// credit note number, so group rows by credit_note_number + date before deciding.
async function main() {
  console.log(`Mode: ${APPLY ? 'APPLY (writing corrections)' : 'DRY RUN (report only)'}`);
  if (PDFS_DIR) console.log(`Local PDF folder: ${PDFS_DIR}`);
  if (MONTH) console.log(`Month filter: ${MONTH}`);
  if (STORE_ID) console.log(`Store filter: ${STORE_ID}`);
  console.log('');

  await ensureReturnTypeColumn();

  const localMap = PDFS_DIR ? await buildLocalTextMap(PDFS_DIR) : new Map();
  if (PDFS_DIR) console.log(`Local folder yielded ${localMap.size} unique credit note numbers\n`);

  const rows = await fetchCreditNotes();
  console.log(`Found ${rows.length} credit_notes rows\n`);

  // Group rows by credit note identity
  const groups = new Map(); // key -> { cn, date, rows: [] }
  for (const row of rows) {
    const key = `${row.credit_note_number}|${row.date}`;
    if (!groups.has(key)) groups.set(key, { cn: row.credit_note_number, date: row.date, rows: [] });
    groups.get(key).rows.push(row);
  }

  const report = [];
  const stats = { corrected: 0, alreadyCorrect: 0, noPdf: 0, errors: 0 };

  for (const { cn, date, rows: groupRows } of groups.values()) {
    let text = null;
    let source = '';

    // 1) Local folder match
    const localSections = localMap.get(cn);
    if (localSections && localSections.length > 0) {
      text = localSections[0];
      source = 'local-pdf';
    }

    // 2) Cloudinary — stored URL first, then rebuild from public_id via env config
    if (!text) {
      const candidates = [];
      const stored = groupRows.find(r => r.cloudinary_url)?.cloudinary_url;
      if (stored && /^https?:\/\//i.test(stored)) candidates.push(stored);
      const publicId = groupRows.find(r => r.cloudinary_public_id)?.cloudinary_public_id;
      if (publicId) {
        try { candidates.push(getFileUrl(publicId)); } catch (_) {}
      }

      for (const url of candidates) {
        try {
          text = await pdfTextFromUrl(url);
          source = 'cloudinary';
          break;
        } catch (e) {
          // file gone from Cloudinary — expected for old notes
        }
      }
    }

    if (!text) {
      stats.noPdf++;
      report.push({ cn, date, source: 'none', returnType: '', reason: '', rowsUpdated: 0, oldTypes: [...new Set(groupRows.map(r => r.return_type || r.reason))].join('|'), status: 'NO PDF AVAILABLE' });
      continue;
    }

    const { returnType, reason } = classifyNoteText(text);

    // Determine current classification: prefer return_type, fall back to reason text
    const currentTypes = new Set(groupRows.map(r => {
      if (r.return_type) return r.return_type;
      return /expired/i.test(r.reason || '') ? 'GRM' : 'GVN';
    }));
    const needsUpdate = currentTypes.size !== 1 || !currentTypes.has(returnType) ||
      groupRows.some(r => r.reason !== reason);

    const rowIds = groupRows.map(r => r.id).join('|');
    const oldTypes = [...new Set(groupRows.map(r => `${r.return_type || '?'}:${r.reason}`))].join('|');

    if (!needsUpdate) {
      stats.alreadyCorrect++;
      report.push({ cn, date, source, returnType, reason, rowsUpdated: 0, oldTypes, status: 'ALREADY CORRECT' });
      continue;
    }

    stats.corrected++;
    report.push({ cn, date, source, returnType, reason, rowsUpdated: APPLY ? groupRows.length : groupRows.length, oldTypes, status: APPLY ? 'UPDATED' : 'WOULD UPDATE' });

    if (APPLY) {
      for (const row of groupRows) {
        await db.execute(
          'UPDATE credit_notes SET reason = ?, return_type = ? WHERE id = ?',
          [reason, returnType, row.id]
        );
      }
    }
  }

  // ---------- Report ----------
  const csvPath = path.join(__dirname, `credit_note_reclassify_${Date.now()}.csv`);
  const header = 'credit_note_number,date,source,return_type,reason,rows,row_ids_or_status_placeholder,old_classification,status';
  const csvRows = report.map(r =>
    [r.cn, r.date, r.source, r.returnType, r.reason, r.rowsUpdated, '', r.oldTypes, r.status]
      .map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')
  );
  await fs.writeFile(csvPath, [header, ...csvRows].join('\n'));

  console.log('\n===== SUMMARY =====');
  console.log(`Credit note groups: ${groups.size}`);
  console.log(`${APPLY ? 'Corrected' : 'Would correct'}: ${stats.corrected}`);
  console.log(`Already correct: ${stats.alreadyCorrect}`);
  console.log(`No PDF available: ${stats.noPdf}`);
  console.log(`Errors: ${stats.errors}`);
  console.log(`\nReport: ${csvPath}`);
  if (!APPLY) console.log('\nThis was a DRY RUN. Re-run with --apply to write changes.');

  await db.end();
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
