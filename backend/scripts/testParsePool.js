// File: backend/scripts/testParsePool.js
// Verifies parsePool returns IDENTICAL output to direct parser calls, and
// measures the wall-clock benefit of parallel worker-thread parsing.
//
// Usage (from backend/):
//   node scripts/testParsePool.js <pdf1> [pdf2 ...]
//   node scripts/testParsePool.js --dir <folder-with-pdfs> [--limit 5]
//   node scripts/testParsePool.js            # auto-finds PDFs under ./test-pdfs or ../invoice
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { parsePdf, POOL_SIZE } = require('../utils/parsePool');

const InvoiceParser = require('../utils/invoiceParser');
const CreditNoteParser = require('../utils/creditNoteParser');
const { parseRosReceiptPDFFromBuffer, parseRosReceiptPDF } = require('../utils/rosReceiptParser');

const KIND_BY_NAME = (name) => {
  const n = name.toLowerCase();
  if (n.includes('crdr') || n.includes('credit')) return 'creditNote';
  if (n.includes('ros') || n.includes('receipt')) return 'rosReceipt';
  return 'invoice';
};

async function directParse(kind, filePath) {
  const buffer = fs.readFileSync(filePath);
  if (kind === 'invoice') return new InvoiceParser().parseFromBuffer(buffer, path.basename(filePath));
  if (kind === 'creditNote') return new CreditNoteParser().parseFromBuffer(buffer, path.basename(filePath));
  return parseRosReceiptPDFFromBuffer(buffer);
}

async function pooledParse(kind, filePath) {
  const buffer = fs.readFileSync(filePath);
  return parsePdf({ kind, buffer, fileName: path.basename(filePath) });
}

function collectPdfs(args) {
  const files = [];
  const dirIdx = args.indexOf('--dir');
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx !== -1 ? parseInt(args[limitIdx + 1], 10) : Infinity;
  if (dirIdx !== -1) {
    const dir = args[dirIdx + 1];
    for (const f of fs.readdirSync(dir)) {
      if (/\.pdf$/i.test(f)) files.push(path.join(dir, f));
      if (files.length >= limit) break;
    }
    return files;
  }
  const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--dir' && args[i - 1] !== '--limit');
  return positional.length ? positional : autoFind();
}

function autoFind() {
  const candidates = [
    path.join(__dirname, '..', 'test-pdfs'),
    path.join(__dirname, '..', '..', 'invoice'),
    path.join(__dirname, '..', 'Uploads'),
  ];
  for (const dir of candidates) {
    try {
      const pdfs = fs.readdirSync(dir).filter((f) => /\.pdf$/i.test(f)).map((f) => path.join(dir, f));
      if (pdfs.length) return pdfs.slice(0, 10);
    } catch {}
  }
  console.error('No PDFs found. Pass file paths or --dir <folder>.');
  process.exit(1);
}

(async () => {
  const pdfs = collectPdfs(process.argv.slice(2));
  if (!pdfs.length) { console.error('No PDFs to test.'); process.exit(1); }

  console.log(`parsePool workers: ${POOL_SIZE}\nTesting ${pdfs.length} file(s)...\n`);

  let pass = 0, fail = 0;
  for (const file of pdfs) {
    const kind = KIND_BY_NAME(path.basename(file));
    const label = `${kind.padEnd(11)} ${path.basename(file)}`;
    try {
      const t0 = Date.now();
      const direct = await directParse(kind, file);
      const tDirect = Date.now() - t0;

      const t1 = Date.now();
      const pooled = await pooledParse(kind, file);
      const tPooled = Date.now() - t1;

      assert.deepStrictEqual(pooled, direct);
      pass++;
      console.log(`PASS  ${label}  direct=${tDirect}ms pooled=${tPooled}ms`);
    } catch (err) {
      fail++;
      console.log(`FAIL  ${label}  ${err.message}`);
    }
  }

  // Concurrency check: N files through the pool at once vs summed direct time
  if (pdfs.length >= 2) {
    const sample = pdfs.slice(0, Math.min(pdfs.length, POOL_SIZE + 1));
    const t0 = Date.now();
    await Promise.all(sample.map((f) => pooledParse(KIND_BY_NAME(path.basename(f)), f)));
    const wallPooled = Date.now() - t0;
    console.log(`\nConcurrent: ${sample.length} files in ${wallPooled}ms wall-clock (pool size ${POOL_SIZE})`);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
