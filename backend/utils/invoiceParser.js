// File: backend/utils/invoiceParserV2.js
//
// Invoice parser V2 - position-aware, multi-invoice, multi-page robust.
//
// Based on the Delicia Foods TAX INVOICE PDF layout:
//
//   - A PDF can contain HUNDREDS of invoices. Each invoice starts at a
//     "TAX INVOICE" block whose details line contains
//       Invoice No. : <no>   Invoice Date : <date>
//     The page footer "Invoice No. & Date : <no> &" does NOT match
//     (there is no colon directly after "No."), so it never splits.
//
//   - An invoice can span MULTIPLE pages. Continuation pages repeat the
//     sender address block and the column header but contain NO new
//     "Invoice No. :" line - items simply continue (Sl. numbers keep
//     incrementing) until the "Total ..." line, RUPEES/Gross/Net Value,
//     Tax Summary and "Term & Condition" footer. Since blocks are split
//     ONLY on invoice-number lines, continuations merge automatically.
//
//   - Item rows look like:
//       1 OP128 LUSH JAMUN - P 19059010 2 NOS 63.75 127.50 0.00 121.42 5.00 6.08
//     = Sl | Code | Description | HSN(8) | Qty | UOM | Rate | Total |
//       Disc% | Taxable | GST Rate | GST Amount
//
//   - Extraction uses pdfjs text POSITIONS (rows by y, columns by x) -
//     pdf-parse glues columns together and breaks item parsing.
//
// Usage:
//   const InvoiceParserV2 = require('../utils/invoiceParserV2');
//   const parser = new InvoiceParserV2();
//   const result = await parser.parseFromBuffer(buffer, fileName);
//   // or parser.parseFromText(text) / parser.parseFromFile(path)

const fs = require('fs');
const path = require('path');

// DD/MM/YYYY -> YYYY-MM-DD
function formatDate(dateStr) {
  const m = String(dateStr || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

// Item row: "<sl> <code4-5> <description> <hsn/sac 4-8> <qty> <uom> <6 numbers>"
// HSN is 8 digits for goods but SAC service codes (TAX INVOICE - SERVICE,
// e.g. 997159/998315) are 6 — accept 4-8 so service-charge invoices parse.
const ITEM_LINE_RE = /^(\d+)\s+([A-Z0-9]{4,5})\s+(.+?)\s+(\d{4,8})\s+(.+)$/;
// Start of an item row whose description wrapped onto the next line(s)
// (pdfjs y-grouping splits long descriptions) — sl + code + non-numeric text.
// The code must contain a digit so summary lines ("1 ITEMS TOTAL", HSN
// totals like "998315 INSTORE ...") can't false-trigger a merge.
const ITEM_START_RE = /^(\d{1,5})\s+(?=[A-Z0-9]*\d)[A-Z0-9]{4,5}\s+\D/;
const ITEM_END_RE = /^Total\s+\d|Tax Summary|Term & Condition|Gross Value|Net Value/;
// Invoice start: must have BOTH "Invoice No. :" and "Invoice Date :"
// (footer "Invoice No. & Date :" fails both patterns)
const INVOICE_START_RE = /Invoice No\.?\s*:\s*([A-Z0-9\/]+)/i;
const INVOICE_DATE_RE = /Invoice Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;
// Store/receiver line contains the shop code e.g. "... ENTERPRISE ( SHAHAD ) - R3309"
const STORE_CODE_RE = /R\d{3,6}/;

class InvoiceParserV2 {
  /**
   * Parse invoice text into structured invoices.
   * @param {string} textContent - raw PDF text (pdfjs-positioned or plain)
   * @returns {Object} { success, invoices, totalInvoices, debugInfo }
   */
  parseFromText(textContent) {
    try {
      const lines = String(textContent)
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 0);

      const blocks = this.splitIntoInvoices(lines);
      const invoices = [];

      blocks.forEach((block, i) => {
        const parsed = this.parseInvoiceBlock(block, i);
        if (parsed && parsed.items && parsed.items.length > 0) {
          invoices.push(parsed);
        }
      });

      return {
        success: true,
        invoices,
        totalInvoices: invoices.length,
        debugInfo: {
          totalLines: lines.length,
          totalBlocks: blocks.length,
          firstLines: lines.slice(0, 10),
        },
      };
    } catch (error) {
      console.error('invoice parse error:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Split lines into per-invoice blocks. A new block starts at each line
   * containing "Invoice No. :" AND "Invoice Date :" (the real header).
   * Everything before the first header (seller address preamble) is dropped.
   */
  splitIntoInvoices(lines) {
    const blocks = [];
    let current = null;

    for (const line of lines) {
      if (INVOICE_START_RE.test(line) && INVOICE_DATE_RE.test(line)) {
        if (current && current.length) blocks.push(current);
        current = [line];
      } else if (current) {
        current.push(line);
      }
    }
    if (current && current.length) blocks.push(current);
    return blocks;
  }

  /**
   * Parse one invoice block (may span several pages) into invoice data.
   * @returns {Object|null}
   */
  parseInvoiceBlock(lines, index) {
    const headerLine = lines.find(l => INVOICE_START_RE.test(l) && INVOICE_DATE_RE.test(l)) || lines[0];

    const noMatch = headerLine.match(INVOICE_START_RE);
    const dateMatch = headerLine.match(INVOICE_DATE_RE);
    let invoiceNo = noMatch ? noMatch[1].trim() : null;
    // Wrapped serial: trailing digits can print on the next line or after a
    // space ("MUM2627/5950" + "6"). Rejoin a pure-digit continuation.
    if (invoiceNo && /\/\d+$/.test(invoiceNo)) {
      const headerIdx = lines.indexOf(headerLine);
      const nextLine = headerIdx >= 0 ? lines[headerIdx + 1] : null;
      if (nextLine && /^\d{1,5}\s*$/.test(nextLine.trim())) {
        invoiceNo += nextLine.trim();
      } else {
        const tail = headerLine.slice(headerLine.indexOf(noMatch[0]) + noMatch[0].length);
        const tm = tail.match(/^\s+(\d{1,5})\b/);
        if (tm) invoiceNo += tm[1];
      }
    }
    const invoiceDate = dateMatch ? formatDate(dateMatch[1]) : null;
    const store = this.extractStoreInfo(lines);

    const items = this.extractItems(lines);
    if (!items.length) return null;

    const totalQty = items.reduce((s, i) => s + i.qty, 0);
    const totalAmount = items.reduce((s, i) => s + i.total, 0);
    const pageCount = lines.filter(l => /Page No\s*:/.test(l)).length || 1;

    return {
      invoiceNo,
      invoiceDate,
      store,
      items,
      totalQty,
      totalAmount,
      pageCount,
      validation: {
        isToday: false, // filled by caller if needed
        isCorrectStore: true,
        isValid: items.length > 0,
      },
      index,
    };
  }

  /**
   * Extract receiver/store line - the line carrying the store code (Rxxxx).
   */
  extractStoreInfo(lines) {
    // Prefer a line with both enterprise name and store code
    for (const line of lines) {
      if (/ENTERPRISE/i.test(line) && STORE_CODE_RE.test(line)) {
        return line.trim();
      }
    }
    // Fallback: any line with a store code
    for (const line of lines) {
      if (STORE_CODE_RE.test(line)) {
        return line.trim();
      }
    }
    return 'Unknown Store';
  }

  /**
   * Extract item rows. Item scanning stops at the "Total ..." summary line
   * (or Tax Summary / Term & Condition if Total is missing). Column-header
   * repeats and page noise simply don't match the item regex and are skipped.
   */
  /**
   * Item rows whose description wraps onto the next pdfjs line arrive as
   * "<sl> <code> <desc…>" with no numeric tail. Join up to 3 following lines
   * until the full "… HSN qty uom rate total disc taxable gstRate gst" tail
   * lands. Merging stops at the items-end markers or a fresh item start so a
   * false start can never swallow the next row.
   */
  mergeWrappedItemLines(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (ITEM_START_RE.test(line) && !this.looksLikeItemTail(line)) {
        let candidate = line;
        for (let j = 1; j <= 3; j++) {
          const nxt = lines[i + j];
          if (nxt === undefined || ITEM_END_RE.test(nxt) || ITEM_START_RE.test(nxt)) break;
          candidate = `${candidate} ${nxt}`;
          if (ITEM_LINE_RE.test(candidate) && this.looksLikeItemTail(candidate)) {
            line = candidate;
            i += j;
            break;
          }
        }
      }
      out.push(line);
    }
    return out;
  }

  extractItems(lines) {
    const items = [];
    const mergedLines = this.mergeWrappedItemLines(lines);
    let inItems = false;

    for (const line of mergedLines) {
      // Enter items region at first plausible item row
      if (!inItems) {
        if (ITEM_LINE_RE.test(line) && this.looksLikeItemTail(line)) {
          inItems = true;
        } else {
          continue;
        }
      }

      // End of items: the "Total <qty> <total> <taxable> <gst>" summary line
      if (/^Total\s+\d/.test(line) || /Tax Summary|Term & Condition|Gross Value|Net Value/.test(line)) {
        break;
      }

      const item = this.parseItemLine(line);
      if (item) items.push(item);
      // non-item lines inside the region (headers, footers, page repeats) ignored
    }

    return items;
  }

  /**
   * Cheap pre-check that the tail after HSN contains enough numeric fields.
   */
  looksLikeItemTail(line) {
    const m = line.match(ITEM_LINE_RE);
    if (!m) return false;
    const tail = m[5].trim().split(/\s+/);
    return tail.length >= 8;
  }

  /**
   * Parse one item line.
   * @returns {Object|null} { slNo, itemCode, itemName, hsnCode, qty, uom, rate, total, taxableValue, gstRate, gstAmount, discount }
   */
  parseItemLine(line) {
    const m = line.match(ITEM_LINE_RE);
    if (!m) return null;

    const [, sl, code, desc, hsn, tailStr] = m;
    const tail = tailStr.trim().split(/\s+/);
    if (tail.length < 8) return null;

    const qty = parseFloat(tail[0]);
    const uom = tail[1];
    const rate = parseFloat(tail[2]);
    const total = parseFloat(tail[3]);
    const discount = parseFloat(tail[4]);
    const taxableValue = parseFloat(tail[5]);
    const gstRate = parseFloat(tail[6]);
    const gstAmount = parseFloat(tail[7]);

    if (!Number.isFinite(qty) || !Number.isFinite(rate) || !Number.isFinite(total)) return null;

    // Description may carry a trailing "(" glued before the HSN - clean it
    const itemName = desc.replace(/\(+\s*$/, '').trim();

    return {
      slNo: parseInt(sl, 10),
      itemCode: code,
      itemName,
      hsnCode: hsn,
      qty,
      uom,
      rate,
      total,
      discount: Number.isFinite(discount) ? discount : 0,
      taxableValue: Number.isFinite(taxableValue) ? taxableValue : null,
      gstRate: Number.isFinite(gstRate) ? gstRate : null,
      gstAmount: Number.isFinite(gstAmount) ? gstAmount : null,
    };
  }

  /**
   * Extract PDF text preserving column layout via pdfjs text positions.
   * pdf-parse glues columns together, so we group text items into rows
   * by y-coordinate and columns by x.
   */
  async extractPdfText(bufferOrPath) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = bufferOrPath instanceof Uint8Array
      ? bufferOrPath
      : new Uint8Array(fs.readFileSync(bufferOrPath));
    const doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;

    const pages = [];
    try {
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();

        const rows = new Map();
        for (const item of tc.items) {
          if (!item.str || !item.str.trim()) continue;
          const y = Math.round(item.transform[5] * 2) / 2;
          const x = item.transform[4];
          if (!rows.has(y)) rows.set(y, []);
          rows.get(y).push({ x, str: item.str });
        }

        const pageLines = [...rows.keys()]
          .sort((a, b) => b - a)
          .map(y =>
            rows.get(y)
              .sort((a, b) => a.x - b.x)
              .map(i => i.str)
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim()
          )
          .filter(l => l.length);

        pages.push(pageLines.join('\n'));
      }
    } finally {
      await doc.destroy();
    }
    return pages.join('\n');
  }

  /**
   * Parse an uploaded file buffer.
   * @param {Buffer} fileBuffer
   * @param {string} fileName - used only for extension detection
   */
  async parseFromBuffer(fileBuffer, fileName) {
    try {
      const ext = path.extname(fileName || '').toLowerCase();
      if (ext === '.txt') {
        return this.parseFromText(fileBuffer.toString('utf8'));
      }
      if (ext === '.pdf') {
        let text;
        try {
          text = await this.extractPdfText(new Uint8Array(fileBuffer));
        } catch (e) {
          console.warn('pdfjs extraction failed, falling back to pdf-parse:', e.message);
          const pdf = require('pdf-parse');
          const pdfData = await pdf(fileBuffer);
          text = pdfData.text;
        }
        return this.parseFromText(text);
      }
      return { success: false, error: `Unsupported file format: ${ext}` };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async parseFromFile(filePath) {
    try {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.txt') {
        const textContent = fs.readFileSync(filePath, 'utf8');
        return this.parseFromText(textContent);
      }
      if (ext === '.pdf') {
        let text;
        try {
          text = await this.extractPdfText(filePath);
        } catch (e) {
          console.warn('pdfjs extraction failed, falling back to pdf-parse:', e.message);
          const pdf = require('pdf-parse');
          const pdfData = await pdf(fs.readFileSync(filePath));
          text = pdfData.text;
        }
        return this.parseFromText(text);
      }
      return { success: false, error: `Unsupported file format: ${ext}` };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Validate parsed invoice data (same contract as the legacy parser).
   * @returns {{ isValid: boolean, errors: string[] }}
   */
  validateParsedData(parsedData) {
    const errors = [];

    if (!parsedData.invoices || parsedData.invoices.length === 0) {
      errors.push('No invoices found in document');
      return { isValid: false, errors };
    }

    parsedData.invoices.forEach((invoice, invIndex) => {
      if (!invoice.invoiceDate) {
        errors.push(`Invoice ${invIndex + 1}: Date not found`);
      }
      if (!invoice.invoiceNo) {
        errors.push(`Invoice ${invIndex + 1}: Invoice number not found`);
      }
      if (!invoice.items || invoice.items.length === 0) {
        errors.push(`Invoice ${invIndex + 1}: No items found`);
      }

      invoice.items?.forEach((item, index) => {
        if (!item.itemCode) {
          errors.push(`Invoice ${invIndex + 1}, Item ${index + 1}: Item code missing`);
        }
        if (!item.qty || item.qty <= 0) {
          errors.push(`Invoice ${invIndex + 1}, Item ${index + 1}: Invalid quantity`);
        }
        if (!item.rate || item.rate <= 0) {
          errors.push(`Invoice ${invIndex + 1}, Item ${index + 1}: Invalid rate`);
        }
      });
    });

    return { isValid: errors.length === 0, errors };
  }
}

module.exports = InvoiceParserV2;
