const fs = require('fs');
const path = require('path');
const { istToday } = require('./businessDates');

// ROS Receipt Parser V2
// ---------------------------------------------------------------------------
// Receipt layout (Delicia Foods):
//   <sender name/address lines>
//   RECEIPT
//   Receipt No. : BHW/26-27 - 35756
//   Date : 25/08/2026
//   Received with thanks from M/s. <receiver>
//   the sum of Rupees : 22945.00 ( ... ) by NACH
//   Date : 25/08/2026 drawn on
//   towards the payment of bills as under
//   <two-column bill table: Doc.typ | Bill Date | Bill No. | Amount | Dr/Cr>
//   Receipt is valid subject to realisation of cheque
//   Authorised Signatory / Printed On : ...
//
// Bill rows come in two flavours:
//   complete : "SR 23/08/2026 MUM2627/47365 11796.00 Dr"
//   orphan   : "CN 12/08/2026 MU2627/CN/35118 Cr"   (amount printed separately)
// Orphan amounts appear as bare numbers (e.g. "Amount 1451.00 1911.00 1038.00")
// and are assigned to orphan bills in reading order.
// Bill numbers can wrap across lines ("MU2627/CN/3570" + "8" -> ".../35708").
//
// Extraction uses pdfjs text POSITIONS (rows by y, items by x) so the two
// table columns stay separated; falls back to pdf-parse glued text.
// ---------------------------------------------------------------------------

const DOC_ANCHOR = /(SR|CN)\s+\d{2}\/\d{2}\/\d{4}/gi;
const BILL_REGION_START = /towards the payment of bills|payment of bills as under|bills as under/i;
const BILL_REGION_END = /Receipt is valid|Authorised Signatory|Authorized Signatory|Printed On/i;
const FOOTER_MARKERS = /Receipt is valid|Authorised Signatory|Authorized Signatory|Printed On/i;

class RosReceiptParserV2 {
  /**
   * Extract PDF text preserving row/column layout via pdfjs text positions.
   * Returns array of pages; each page is array of rows; each row is array of
   * {x, str} items sorted left->right.
   */
  async extractPdfItems(bufferOrPath) {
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

        const pageRows = [...rows.keys()]
          .sort((a, b) => b - a) // PDF y grows upward -> top first
          .map(y =>
            rows.get(y)
              .sort((a, b) => a.x - b.x)
              .map(i => ({ x: i.x, str: i.str }))
          )
          .filter(r => r.length);

        pages.push(pageRows);
      }
    } finally {
      await doc.destroy();
    }
    return pages;
  }

  /** Flatten positioned pages into plain text lines (fallback-friendly). */
  pagesToText(pages) {
    return pages
      .map(pageRows =>
        pageRows
          .map(row => row.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim())
          .filter(l => l.length)
          .join('\n')
      )
      .join('\n');
  }

  /**
   * Parse ROS receipt text into the legacy data contract:
   * { receipt_number, receipt_date, received_from, total_amount,
   *   payment_method, bills: [{doc_type,bill_date,bill_number,amount,dr_cr}] }
   */
  parseFromText(text) {
    try {
      const cleanText = String(text).replace(/\r/g, '');
      const lines = cleanText
        .split('\n')
        .map(l => l.replace(/\s+/g, ' ').trim())
        .filter(l => l.length > 0);

      const receipt = this.parseHeader(lines);
      const bills = this.parseBills(lines);

      if (!receipt.receipt_number && bills.length === 0) {
        return { success: false, error: 'No receipt data found in PDF' };
      }

      return {
        success: true,
        data: {
          receipt_number: receipt.receipt_number || `UNKNOWN-${Date.now()}`,
          receipt_date: receipt.receipt_date || istToday(),
          received_from: receipt.received_from || 'Unknown',
          total_amount: receipt.total_amount || 0,
          payment_method: receipt.payment_method || 'UNKNOWN',
          bills,
        },
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  parseHeader(lines) {
    const fullText = lines.join('\n');

    // Receipt number: "Receipt No. : BHW/26-27 - 35756" (spaces around dash ok)
    let receiptNumber = null;
    const rnMatch = fullText.match(/Receipt\s*No\.?\s*:\s*([A-Za-z0-9][A-Za-z0-9\s\/-]*)/i);
    if (rnMatch) {
      // cut at first date or newline-ish boundary; "Date" may be glued to the
      // serial with no colon inside the captured group ("...66128Date")
      let raw = rnMatch[1].split(/\n|Date/i)[0];
      raw = raw.replace(/\s+/g, '').replace(/[A-Za-z]+$/, '');
      if (raw) receiptNumber = raw;
    }
    if (!receiptNumber) {
      const fallback = fullText.match(/BHW[\/\-\d\s]+/);
      if (fallback) receiptNumber = fallback[0].replace(/\s+/g, '');
    }

    // Receipt date: first "Date : DD/MM/YYYY" (there are two - header + "drawn on")
    let receiptDate = null;
    const dateMatch = fullText.match(/Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
    if (dateMatch) receiptDate = formatDate(dateMatch[1]);

    // Received from
    let receivedFrom = 'Unknown';
    const rfMatch = fullText.match(/Received with thanks from\s+M\/s\.\s*([^,\n]+)/i)
      || fullText.match(/Received from[:\s]+([^\n,]+?)(?=,|\s+the sum|\s*$)/i);
    if (rfMatch) receivedFrom = rfMatch[1].trim();

    // Total amount: "the sum of Rupees : 22945.00"
    let totalAmount = 0;
    const taMatch = fullText.match(/sum of Rupees\s*:?\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (taMatch) totalAmount = parseFloat(taMatch[1].replace(/,/g, '')) || 0;

    // Payment method
    let paymentMethod = 'UNKNOWN';
    const pmMatch = fullText.match(/\bby\s+(NACH|CASH|CHEQUE|BANK\s*TRANSFER|ONLINE|UPI|DD)\b/i)
      || fullText.match(/\b(NACH|CASH|CHEQUE|BANK\s*TRANSFER|ONLINE|UPI|DD)\b/i);
    if (pmMatch) paymentMethod = pmMatch[1].toUpperCase().replace(/\s+/g, ' ');

    return { receipt_number: receiptNumber, receipt_date: receiptDate, received_from: receivedFrom, total_amount: totalAmount, payment_method: paymentMethod };
  }

  /**
   * Extract bill entries from the bills table region.
   * Works on plain lines but also accepts positioned rows ({x,str}[]) so the
   * two table columns stay separated when available.
   */
  parseBills(linesOrRows) {
    // Normalise input to array of row-text strings
    const rows = (linesOrRows || []).map(row =>
      Array.isArray(row) ? row.map(i => i.str).join(' ') : String(row)
    ).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

    // Locate bills region
    let start = -1;
    let end = rows.length;
    for (let i = 0; i < rows.length; i++) {
      if (start === -1 && BILL_REGION_START.test(rows[i])) start = i;
      if (BILL_REGION_END.test(rows[i])) { end = i; break; }
    }
    if (start === -1) {
      // Fallback: first row containing a doc anchor or the column header
      const fallbackIdx = rows.findIndex(r => {
        DOC_ANCHOR.lastIndex = 0;
        const hasAnchor = DOC_ANCHOR.test(r);
        DOC_ANCHOR.lastIndex = 0;
        return hasAnchor || /(Doc\.?\s*typ|Bill\s*Date|Bill\s*No)/i.test(r);
      });
      if (fallbackIdx === -1) return [];
      // If the fallback row itself holds bill entries, keep it
      DOC_ANCHOR.lastIndex = 0;
      const keepRow = DOC_ANCHOR.test(rows[fallbackIdx]);
      DOC_ANCHOR.lastIndex = 0;
      start = keepRow ? fallbackIdx - 1 : fallbackIdx;
    }
    const region = rows.slice(start + 1, end);

    // Wrapped serial fragments print as a row containing ONLY digits
    // ("83", "6") - they belong to the bill on the previous row. Merge them
    // BEFORE anchor splitting so they can't leak into a neighbouring segment.
    for (let i = region.length - 1; i > 0; i--) {
      if (/^\d{1,5}$/.test(region[i])) {
        region[i - 1] = `${region[i - 1]} ${region[i]}`;
        region.splice(i, 1);
      }
    }

    // Join region into segments split at each "SR|CN + date" anchor
    const regionText = region.join('\n');
    const entries = [];
    const anchorRe = new RegExp(DOC_ANCHOR.source, 'gi');
    let m;
    const anchors = [];
    while ((m = anchorRe.exec(regionText)) !== null) {
      anchors.push({ index: m.index, type: m[1].toUpperCase(), date: m[0].replace(/^(SR|CN)\s+/i, '') });
    }
    if (anchors.length === 0) return [];

    for (let i = 0; i < anchors.length; i++) {
      const segStart = anchors[i].index + anchors[i].type.length; // skip "SR "/"CN "
      const nextAnchor = anchors[i + 1];
      const segText = regionText.slice(segStart, nextAnchor ? nextAnchor.index : regionText.length);
      entries.push(this.parseBillSegment(anchors[i], segText));
    }

    // Assign orphan amounts (entries with no amount) from bare-amount rows
    this.assignOrphanAmounts(entries, region);

    return entries
      .filter(e => e.bill_number)
      .map(e => ({
        doc_type: e.doc_type,
        bill_date: formatDate(e.bill_date),
        bill_number: e.bill_number,
        amount: e.amount,
        dr_cr: e.dr_cr,
      }));
  }

  parseBillSegment(anchor, segText) {
    // segText begins right after "SR "/"CN " and contains: date billNo [amount] [Dr|Cr] ...
    // First token must be the bill date
    const dateMatch = segText.match(/^\s*(\d{2}\/\d{2}\/\d{4})/);
    const billDate = dateMatch ? dateMatch[1] : null;

    let rest = dateMatch ? segText.slice(dateMatch[0].length) : segText;

    // Amount: first \d+\.\d{2} token; Dr/Cr after it (or standalone)
    const amountMatch = rest.match(/(\d[\d,]*\.\d{2})/);
    let amount = null;
    let billNumber = null;
    let drCr = null;
    let after = '';

    if (amountMatch) {
      amount = parseFloat(amountMatch[1].replace(/,/g, ''));
      // Sanity: receipt bill amounts never reach 1 crore. A larger value means
      // the bill serial got glued into the amount (6-digit invoice numbers) -
      // drop it so the orphan-amount pass can assign the real value instead.
      if (amount !== null && amount > 9999999.99) {
        console.warn(`ROS V2: suspect glued amount ${amountMatch[1]} for doc ${anchor.type} ${billDate} - treating as missing`);
        amount = null;
      }
      // bill number = text before amount; dr/cr = text after amount
      const before = rest.slice(0, amountMatch.index);
      after = rest.slice(amountMatch.index + amountMatch[0].length);
      billNumber = cleanBillNumber(before);
      const drMatch = after.match(/\b(Dr|Cr)\b/i);
      if (drMatch) drCr = drMatch[1][0].toUpperCase() + drMatch[1].slice(1).toLowerCase();
    } else {
      // No amount: bill number = leading token(s); Dr/Cr may still be present
      const drMatch = rest.match(/\b(Dr|Cr)\b/i);
      const head = drMatch ? rest.slice(0, drMatch.index) : rest;
      billNumber = cleanBillNumber(head);
      if (drMatch) drCr = drMatch[1][0].toUpperCase() + drMatch[1].slice(1).toLowerCase();
    }

    // dr_cr fallback by doc type: SR -> Dr, CN -> Cr
    if (!drCr) drCr = anchor.type === 'SR' ? 'Dr' : 'Cr';

    // Wrapped serial: the last 1-5 digits of a bill number can print on the
    // next line, landing either between the amount and Dr/Cr ("4002.00\n83 Cr")
    // or right after Dr/Cr ("4002.00 Cr\n83"). Rejoin them onto bill_number.
    // Only pure-integer tokens qualify - amounts always carry ".dd" decimals.
    if (billNumber && /\/\d+$/.test(billNumber) && amount !== null) {
      const wrapRe = /^(\d{1,5})(?![\d.,\/-])/;
      const drM = after.match(/\b(Dr|Cr)\b/i);
      if (drM) {
        const beforeDr = after.slice(0, drM.index);
        const afterDr = after.slice(drM.index + drM[0].length);
        let tail = null;
        const mBefore = beforeDr.match(/^\s*(\d{1,5})\s*$/);
        if (mBefore) tail = mBefore[1];
        else {
          const mAfter = afterDr.match(new RegExp('^\\s*' + wrapRe.source));
          if (mAfter) tail = mAfter[1];
        }
        if (tail && !billNumber.endsWith(tail)) {
          billNumber += tail;
        }
      }
    }

    return {
      doc_type: anchor.type,
      bill_date: billDate,
      bill_number: billNumber,
      amount: amount === null ? null : amount,
      dr_cr: drCr,
      _hasAmount: amount !== null,
    };
  }

  /**
   * Left-column entries often lack an amount on their row; the amounts are
   * printed as bare numbers in reading order. Zip them in order.
   */
  assignOrphanAmounts(entries, regionRows) {
    const orphans = entries.filter(e => e.amount === null);
    if (orphans.length === 0) return;

    // Collect bare amount tokens - only from rows BEFORE the first bill-anchor
    // row. Detached left-column amounts are printed above the table; amounts
    // appearing after anchors belong to wrapped bill numbers, not orphans.
    const bareAmounts = [];
    for (const row of regionRows) {
      const rowText = Array.isArray(row) ? row.map(i => i.str).join(' ') : String(row);
      DOC_ANCHOR.lastIndex = 0;
      if (DOC_ANCHOR.test(rowText)) break; // reached the bill rows - stop
      DOC_ANCHOR.lastIndex = 0;
      // rows like "Amount 1451.00 1911.00 1038.00 For DELICIA FOODS" or "11149.00 Dr"
      const tokens = rowText.match(/\d[\d,]*\.\d{2}/g);
      if (!tokens) continue;
      for (const t of tokens) bareAmounts.push(parseFloat(t.replace(/,/g, '')));
    }

    if (bareAmounts.length < orphans.length) {
      console.warn(`ROS V2: ${orphans.length} orphan bills but only ${bareAmounts.length} bare amounts found`);
    }
    orphans.forEach((e, i) => {
      if (i < bareAmounts.length) e.amount = bareAmounts[i];
    });
  }

  async parseFromTextOrBuffer(bufferOrPath, fileName) {
    const ext = path.extname(fileName || '').toLowerCase();
    if (ext === '.txt') {
      return this.parseFromText(fs.readFileSync(bufferOrPath, 'utf8'));
    }
    let pages;
    try {
      pages = await this.extractPdfItems(bufferOrPath);
    } catch (e) {
      console.warn('pdfjs extraction failed, falling back to pdf-parse:', e.message);
      const pdf = require('pdf-parse');
      const pdfData = await pdf(bufferOrPath instanceof Uint8Array ? Buffer.from(bufferOrPath) : fs.readFileSync(bufferOrPath));
      return this.parseFromText(pdfData.text);
    }
    // Prefer positioned rows for bill parsing; header from flattened text
    const flatText = this.pagesToText(pages);
    const header = this.parseHeader(flatText.split('\n').map(l => l.trim()).filter(Boolean));
    const bills = this.parseBills(pages.flat());
    if (!header.receipt_number && bills.length === 0) {
      return { success: false, error: 'No receipt data found in PDF' };
    }
    return {
      success: true,
      data: {
        receipt_number: header.receipt_number || `UNKNOWN-${Date.now()}`,
        receipt_date: header.receipt_date || istToday(),
        received_from: header.received_from || 'Unknown',
        total_amount: header.total_amount || 0,
        payment_method: header.payment_method || 'UNKNOWN',
        bills,
      },
    };
  }

  async parseFromBuffer(fileBuffer, fileName) {
    try {
      return await this.parseFromTextOrBuffer(new Uint8Array(fileBuffer), fileName || 'receipt.pdf');
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  async parseFromFile(filePath) {
    try {
      return await this.parseFromTextOrBuffer(filePath, filePath);
    } catch (error) {
      return { success: false, error: error.message };
    }
  }
}

// ---- helpers ---------------------------------------------------------------

function cleanBillNumber(raw) {
  if (!raw) return null;
  // Keep alphanumerics, slashes, dashes; strip everything else incl. newlines
  let s = String(raw).replace(/[^A-Za-z0-9\/\-]/g, '');
  // Remove leading/trailing slashes/dashes
  s = s.replace(/^[\/\-]+|[\/\-]+$/g, '');
  return s || null;
}

function formatDate(dateStr) {
  try {
    const [day, month, year] = dateStr.split('/');
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  } catch {
    return istToday();
  }
}

// ---- V1-compatible function exports ----------------------------------------

const parser = new RosReceiptParserV2();

async function parseRosReceiptPDFFromBuffer(buffer) {
  try {
    const result = await parser.parseFromBuffer(buffer, 'receipt.pdf');
    return result;
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function parseRosReceiptPDF(filePath) {
  try {
    return await parser.parseFromFile(filePath);
  } catch (error) {
    return { success: false, error: error.message };
  }
}

module.exports = {
  parseRosReceiptPDF,
  parseRosReceiptPDFFromBuffer,
  RosReceiptParserV2,
};
