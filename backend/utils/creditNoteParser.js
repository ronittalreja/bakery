const logger = require('../utils/logger').createLogger('creditNoteParser');
// File: backend/utils/creditNoteParser.js
//
// Credit note parser - reason-line based GRM/GVN/EXTRA classification.
//
// Based on the Delicia Foods CREDIT NOTE PDF layout:
//
//   - A PDF can contain MULTIPLE credit notes. Each starts at a
//     "Credit Note No. : <no>" line and runs until the next one (page
//     footers "Page No: X of Y" are noise - items may continue on the
//     next page under a repeated column header with NO date line, in
//     which case they merge into the previous return-date group).
//
//   - Return dates appear inside the items section as lines like:
//       Your GVN No. : 121427 Date : 12/11/2026
//       Tax Invoice : 31/10/2026 Date : 31/10/2026
//       : 121423 Date : 27/10/2026            (prefix truncated by PDF)
//     Items following a date line belong to that return date.
//
//   - After "Sl. Reason for Credit Note" (until "Tax Summary"), reason
//     lines appear as "N <REASON>". The Sl. number is IGNORED - reasons
//     map to return-date groups strictly by ORDER OF APPEARANCE:
//       1st reason -> 1st date group, 2nd -> 2nd, etc.
//
//   - Type mapping:
//       EXPIRED GOODS             -> GRM
//       DAMAGED GOODS             -> GVN
//       SHORT RECEIVE/RECEIVED    -> GVN
//       ADDITIONAL DISCOUNT GIVEN -> GVN
//       anything else / missing   -> EXTRA
//
// Usage:
//   const CreditNoteParser = require('../utils/creditNoteParser');
//   const parser = new CreditNoteParser();
//   const result = await parser.parseFromFile(filePath);  // or parseFromText(text)

const fs = require('fs');
const path = require('path');
const pdf = require('pdf-parse');

// Ordered reason patterns - first match wins
const REASON_PATTERNS = [
  { re: /EXPIRED\s+GOODS/i, type: 'GRM', label: 'EXPIRED GOODS' },
  { re: /DAMAGED\s+GOODS/i, type: 'GVN', label: 'DAMAGED GOODS' },
  { re: /SHORT\s+RECEIV(?:E|ED|ES|ING)?/i, type: 'GVN', label: 'SHORT RECEIPT' },
  { re: /ADDITIONAL\s+DISCOUNT/i, type: 'GVN', label: 'ADDITIONAL DISCOUNT GIVEN' },
];

/**
 * Classify a credit note type from its reason text.
 * @param {string|null} reason
 * @returns {'GRM'|'GVN'|'EXTRA'}
 */
function classifyReason(reason) {
  if (reason) {
    for (const p of REASON_PATTERNS) {
      if (p.re.test(reason)) return p.type;
    }
    return 'EXTRA'; // known section, unknown reason text
  }
  return 'EXTRA'; // no reason line at all
}

// DD/MM/YYYY -> YYYY-MM-DD
function formatDate(dateStr) {
  const m = String(dateStr || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

// Noise lines that can appear inside the items region (page repeats, footers)
const NOISE_PATTERNS = [
  /^DELICIA FOODS/i,
  /^CREDIT NOTE$/i,
  /^Address\s*:/i,
  /^GSTIN\s*:/i,
  /^ACK/i,
  /^QR CODE$/i,
  /^Details of (Receiver|Returns)/i,
  /^Page No\s*:/i,
  /^For DELICIA/i,
  /^Subject to /i,
  /^Dealer Name/i,
  /^Tax is Payble/i,
  /^IRN No/i,
  /^Date\s*:/i, // bare CN date line (already captured); date markers have GVN/Tax Invoice context
];

class CreditNoteParser {
  /**
   * Parse credit note text into structured credit notes.
   * @param {string} textContent - raw PDF text
   * @returns {Object} { success, creditNotes, totalCreditNotes }
   */
  parseFromText(textContent) {
    try {
      const lines = String(textContent)
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 0);

      const blocks = this.splitIntoCreditNotes(lines);
      const creditNotes = [];

      blocks.forEach((block, i) => {
        const parsed = this.parseCreditNoteBlock(block, i);
        creditNotes.push(...parsed);
      });

      return {
        success: true,
        creditNotes,
        totalCreditNotes: creditNotes.length,
      };
    } catch (error) {
      logger.error('credit note parse error:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Split lines into per-document blocks at each "Credit/Debit Note No. :" line.
   * Footer text "Credit Note No. & Date :" does NOT match (no colon after "No.").
   */
  splitIntoCreditNotes(lines) {
    const blocks = [];
    let current = null;

    for (const line of lines) {
      if (/(?:Credit|Debit) Note No\.?\s*:/.test(line)) {
        if (current && current.length) blocks.push(current);
        current = [line];
      } else if (current) {
        current.push(line);
      }
      // lines before the first Credit Note No. are preamble - ignored
    }
    if (current && current.length) blocks.push(current);
    return blocks;
  }

  /**
   * Parse one credit note block into entries split by return date.
   * @returns {Array} one entry per return-date group
   */
  parseCreditNoteBlock(lines, blockIndex) {
    const isDebitNote = lines.some((l) => /Debit Note No/i.test(l));
    const creditNoteNumber = this.extractCreditNoteNumber(lines);
    const { date: cnDate, itemsStart } = this.extractHeaderInfo(lines);
    const receiver = this.extractReceiver(lines);
    const isGVNFormat = lines.some(l => /Your GVN No/i.test(l));

    // --- Items region: from column header to "Gross Total"/"Reason"/"Tax Summary" ---
    const itemsEnd = this.findItemsEnd(lines, itemsStart);
    const itemLines = this.mergeWrappedItems(lines.slice(itemsStart, itemsEnd));

    // Extract date markers + items in order
    const groups = []; // [{ returnDate, items: [] }]
    let currentGroup = null;

    for (const line of itemLines) {
      // Return-date marker? (GVN no / Tax Invoice / truncated variants)
      const dateMatch = this.extractReturnDateMarker(line);
      if (dateMatch) {
        const returnDate = formatDate(dateMatch);
        currentGroup = groups.find(g => g.returnDate === returnDate) || null;
        if (!currentGroup) {
          currentGroup = { returnDate, items: [] };
          groups.push(currentGroup);
        }
        continue;
      }

      // Column header repeat - skip (items continue under previous date)
      if (/Item Description of Goods/.test(line)) continue;

      // Item line? (spaced format, then compact no-space format)
      const item = this.parseItemLine(line) || this.parseCompactItemLine(line);
      if (item) {
        if (!currentGroup) {
          // Items before any date marker -> group under credit note date
          currentGroup = { returnDate: cnDate, items: [] };
          groups.push(currentGroup);
        }
        item.returnDate = currentGroup.returnDate;
        currentGroup.items.push(item);
      }
      // everything else is noise - ignored
    }

    // --- Totals ---
    const totals = this.extractTotals(lines);

    // --- Reasons (ordered, sl ignored) ---
    const reasons = this.extractReasons(lines);

    // --- Build one entry per return-date group, type from ordered reason ---
    // Exception: a single reason applies to ALL date groups (one reason can
    // cover multiple return dates in the same credit note)
    const singleReason = reasons.length === 1 ? reasons[0] : null;
    const entries = [];
    groups.forEach((group, gi) => {
      if (!group.items.length) return;
      const reasonInfo = singleReason || reasons[gi] || null;
      const reasonText = reasonInfo ? reasonInfo.reason : null;
      const type = isDebitNote ? 'debit' : classifyReason(reasonText);
      const groupTotals = this.calculateGroupTotals(group.items);

      entries.push({
        creditNoteNumber,
        date: cnDate,
        returnDate: group.returnDate,
        receiver,
        items: group.items.map(it => ({ ...it, type })),
        totals: groupTotals,
        docTotals: totals,
        reason: reasonText,
        reasonSl: reasonInfo ? reasonInfo.sl : null,
        type,
        isDebitNote,
        totalItems: group.items.length,
        index: `${blockIndex}_${group.returnDate}`,
        isGVNFormat,
      });
    });

    if (!entries.length) {
      logger.debug(`credit note ${creditNoteNumber} produced no items`);
    }
    return entries;
  }

  extractCreditNoteNumber(lines) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/(?:Credit|Debit) Note No\.?\s*:\s*([A-Z0-9\/-]+)/i);
      if (m) {
        let num = m[1];
        // Wrapped serial: trailing digits can print on the next line or after
        // a space ("MU2627/CN/3570" + "8"). Rejoin a pure-digit continuation.
        if (/\/\d+$/.test(num)) {
          const next = lines[i + 1];
          if (next && /^\d{1,5}\s*$/.test(next.trim())) {
            num += next.trim();
          } else {
            const tail = lines[i].slice(lines[i].indexOf(m[0]) + m[0].length);
            const tm = tail.match(/^\s+(\d{1,5})\b/);
            if (tm) num += tm[1];
          }
        }
        return num;
      }
    }
    return null;
  }

  /**
   * Credit note date + index of the items column-header line.
   * The CN date is the first "Date : DD/MM/YYYY" before the items header.
   */
  extractHeaderInfo(lines) {
    let itemsStart = -1;
    let cnDate = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (itemsStart === -1 && /Item Description of Goods/.test(line)) {
        itemsStart = i;
        break;
      }
      if (!cnDate) {
        const m = line.match(/Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/);
        if (m) cnDate = formatDate(m[1]);
      }
    }
    if (itemsStart === -1) itemsStart = lines.length;
    return { date: cnDate, itemsStart };
  }

  /**
   * Receiver/store block.
   * Layouts seen:
   *   "Details of Receiver Details of Returns of Goods"  (name on a later line)
   *   "... Details of Receiver OM SHREE ... - R3309"     (name inline)
   * GSTIN may sit after "Details of Returns of Goods" / "QR CODE" lines.
   */
  extractReceiver(lines) {
    let gstin = null;
    let name = null;
    const addressLines = [];
    let inReceiver = false;
    const NAME_NOISE = /SHOP NO|OPP |Thane|Maharashtra|Address|MANKOLI|NAKA|BHIWANDI|COMPLEX|FLOOR|POST|DISTRICT/i;
    // Section ends at page footer / next section markers
    const SECTION_END = /Page No\s*:|Dealer Name|For\s+DELICIA|Subject to|Sl\.\s*Item|Item Description of Goods|Tax Summary|Sl\.\s*Reason|Gross Total|CREDIT NOTE/i;

    for (const line of lines) {
      if (/Details of Receiver/i.test(line)) {
        inReceiver = true;
        // Text after the marker on the same line may already be the name
        const after = line.replace(/.*Details of Receiver/i, '').trim();
        const cleaned = after.replace(/Details of Returns of Goods.*/i, '').trim();
        if (cleaned && !NAME_NOISE.test(cleaned) && !/QR CODE|GSTIN|State:|Details of|CREDIT NOTE/i.test(cleaned)) {
          name = cleaned;
        }
        continue;
      }
      if (!inReceiver) continue;
      if (SECTION_END.test(line)) break;
      // Structural noise never becomes name or address
      if (/QR CODE|GSTIN\s*:|State:|Details of|IRN|ACK|CIN|Email|Tax is|Page No|^UOM$|^Rate$|^Total$|^Amount$|^Qty$|^HSN/i.test(line)) {
        // GSTIN line inside receiver block -> capture store GSTIN
        const gm = line.match(/GSTIN\s*:\s*([0-9A-Z]+)/i);
        if (gm && !gstin) gstin = gm[1];
        continue;
      }
      if (!name && /[A-Za-z]{3,}/.test(line) && !NAME_NOISE.test(line)) {
        name = line;
      } else if (name) {
        addressLines.push(line);
      }
    }

    return {
      name,
      gstin,
      address: addressLines.filter(Boolean).join(', ') || null,
      raw: null,
    };
  }

  findItemsEnd(lines, itemsStart) {
    for (let i = itemsStart; i < lines.length; i++) {
      if (/^Gross Total/i.test(lines[i]) || /^Sl\.\s*Reason for (?:Credit|Debit) Note/i.test(lines[i]) || /^Tax Summary/i.test(lines[i])) {
        return i;
      }
    }
    return lines.length;
  }

  /**
   * Detect a return-date marker line inside the items region.
   * Handles: "Your GVN No. : N Date : D", "Tax Invoice : X Date : D",
   * and truncated ": N Date : D" variants. Returns the raw date string.
   */
  extractReturnDateMarker(line) {
    // Must look like a date reference line, not a bare item or header
    if (!/Date\s*:\s*\d{1,2}\/\d{1,2}\/\d{4}/i.test(line)) return null;
    // CN header date lines are excluded by position (before itemsStart);
    // inside items region any "Date : D" with GVN/Tax Invoice/: prefix is a marker
    if (/Your GVN No|Tax Invoice|^:\s*\d+\s*Date\s*:/i.test(line)) {
      const m = line.match(/Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
      return m ? m[1] : null;
    }
    // merged header+date line: "Sl. Item Description of Goods : 121423 Date : 27/10/2026"
    if (/Item Description of Goods.*Date\s*:/i.test(line)) {
      const m = line.match(/Date\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
      return m ? m[1] : null;
    }
    return null;
  }

  /**
   * Parse a single-line item:
   *   1 OG149 ROYAL BEAUTY - S 19059010 1.00 NOS 318.75 318.75 0.00 303.57 5.00 15.18
   * sl, code, description, hsn(8), qty, uom, rate, total, rtd, taxable, gstRate, amount
   */
  parseItemLine(line) {
    const m = line.match(
      /^(\d+)\s+([A-Za-z0-9]+)\s+(.+?)\s+(\d{8})\s+(\d+(?:\.\d+)?)\s+([A-Za-z]+)?\s*(\d+\.\d{2})\s+(\d+\.\d{2})\s+(\d+\.\d{2})\s+(\d+\.\d{2})\s+(\d+\.\d{2})\s+(\d+\.\d{2})\s*$/
    );
    if (!m) return null;

    const [, sl, itemCode, description, hsnCode, qty, , rate, total, rtd, taxable, taxRate, amount] = m;

    return {
      sl: parseInt(sl, 10),
      itemCode,
      description: description.trim(),
      hsnCode,
      quantity: parseFloat(qty),
      rate: parseFloat(rate),
      total: parseFloat(total),
      rtd: parseFloat(rtd),
      taxable: parseFloat(taxable),
      taxRate: parseFloat(taxRate),
      amount: parseFloat(amount),
    };
  }

  /**
   * Compact format — pdf-parse merges all columns with no spaces:
   *   1OG152ALPINE CHOCO - S190590102.00NOS337.50675.000.00642.865.0032.14
   * sl, itemCode, description, hsn(8), qty, uom, rate, total, rtd, taxable, taxRate, amount
   * Only used when parseItemLine fails — the spaced format is untouched.
   */
  parseCompactItemLine(line) {
    const m = line.match(
      /^(\d{1,3})([A-Z]{2}\d{3,4})([A-Z0-9][A-Z0-9 .()&'/-]*?)(\d{8})(\d+\.\d{2})([A-Za-z]{2,6})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})$/
    );
    if (!m) return null;
    const [, sl, itemCode, description, hsnCode, qty, , rate, total, rtd, taxable, taxRate, amount] = m;
    if (!description || !description.trim()) return null;
    return {
      sl: parseInt(sl, 10),
      itemCode,
      description: description.trim(),
      hsnCode,
      quantity: parseFloat(qty),
      rate: parseFloat(rate),
      total: parseFloat(total),
      rtd: parseFloat(rtd),
      taxable: parseFloat(taxable),
      taxRate: parseFloat(taxRate),
      amount: parseFloat(amount),
    };
  }

  /**
   * Some PDFs wrap a compact item across 2-3 lines: the sl+code+description
   * start on one line, the description continues, and the numeric tail
   * (hsn+qty+uom+6 amounts) lands on its own line:
   *   1SR042ADDITIONAL DISCOUNT FOR SWIGGY ( NON-
   *   GST )
   *   160100101.00NOS2623.002623.000.002623.000.000.00
   * Merge those back into a single line so parseCompactItemLine can read it.
   * Lines that don't form a complete wrapped item are left untouched.
   */
  mergeWrappedItems(itemLines) {
    const TAIL = /^(\d{8})(\d+\.\d{2})([A-Za-z]{2,6})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})(\d+\.\d{2})\s*$/;
    const HEAD = /^(\d{1,3})([A-Z]{2}\d{3,4})/;
    const consumed = new Set();
    const merged = [];

    for (let j = 0; j < itemLines.length; j++) {
      if (consumed.has(j)) continue;
      const line = itemLines[j];
      if (!TAIL.test(line.trim())) { merged.push(line); continue; }

      // Walk back up to 4 lines for the sl+code head; everything between must
      // be plain description continuation (no markers, headers or items).
      let headIdx = -1;
      for (let k = j - 1; k >= Math.max(0, j - 4); k--) {
        if (consumed.has(k)) break;
        const prev = itemLines[k].trim();
        if (!prev) continue;
        if (HEAD.test(prev)) { headIdx = k; break; }
        if (this.extractReturnDateMarker(prev) || /Item Description of Goods/.test(prev)) break;
        // a line that already parses as a full item means no wrap in progress
        if (this.parseItemLine(prev) || this.parseCompactItemLine(prev)) break;
      }
      if (headIdx === -1) { merged.push(line); continue; }

      const parts = [itemLines[headIdx].trimEnd()];
      let ok = true;
      for (let k = headIdx + 1; k < j; k++) {
        const mid = itemLines[k].trim();
        if (!mid) continue;
        if (this.extractReturnDateMarker(mid) || /Item Description of Goods/.test(mid) ||
            this.parseItemLine(mid) || this.parseCompactItemLine(mid)) { ok = false; break; }
        parts.push(mid);
      }
      if (!ok) { merged.push(line); continue; }
      parts.push(line.trim());
      for (let k = headIdx; k <= j; k++) consumed.add(k);
      merged.push(parts.join(' '));
    }
    return merged;
  }

  extractTotals(lines) {
    const totals = {};
    for (const line of lines) {
      let m;
      if ((m = line.match(/Gross Total\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.-]+)/))) {
        totals.grossQty = parseFloat(m[1]);
        totals.grossTotal = parseFloat(m[2]);
        totals.taxableTotal = parseFloat(m[3]);
        totals.taxTotal = parseFloat(m[4]);
      }
      if ((m = line.match(/Gross Value\s+([\d.]+)/))) totals.grossValue = parseFloat(m[1]);
      if ((m = line.match(/Return Charges Total\s*:\s*([\d.]+)/))) totals.returnCharges = parseFloat(m[1]);
      if ((m = line.match(/Round off\s+([\d.-]+)/))) totals.roundOff = parseFloat(m[1]);
      if ((m = line.match(/Net Value\s+([\d.]+)/))) totals.netValue = parseFloat(m[1]);
      if ((m = line.match(/RUPEES\s+(.+?)\s+ONLY/i))) totals.inWords = m[1].trim();
    }
    return totals;
  }

  /**
   * Reason lines between "Reason for Credit Note" and "Tax Summary".
   * Sl numbers are ignored for mapping - order of appearance is what counts.
   * @returns {Array<{sl:number, reason:string}>}
   */
  extractReasons(lines) {
    const reasons = [];
    let inSection = false;
    // Section ends at whatever comes next - layout varies between PDFs
    const SECTION_END = /Tax Summary|Details of Receiver|Page No\s*:|Dealer Name|For\s+DELICIA|Subject to|Sl\.\s*Item|Item Description of Goods|Gross Total/i;

    for (const line of lines) {
      if (/Reason for (?:Credit|Debit) Note/i.test(line)) { inSection = true; continue; }
      if (inSection) {
        if (SECTION_END.test(line)) break;
        // sl number may be glued to the reason ("1SHORT RECEIVE")
        const m = line.match(/^(\d+)\s*(.+)$/);
        if (m && m[2].trim()) reasons.push({ sl: parseInt(m[1], 10), reason: m[2].trim() });
      }
    }
    return reasons;
  }

  calculateGroupTotals(items) {
    const grossValue = Math.round(items.reduce((s, i) => s + i.total, 0) * 100) / 100;
    return {
      quantity: items.reduce((s, i) => s + i.quantity, 0),
      grossValue,
      // item.total already includes tax, so gross == net payable for the split
      netValue: grossValue,
      taxableValue: Math.round(items.reduce((s, i) => s + i.taxable, 0) * 100) / 100,
      taxAmount: Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100,
    };
  }

  /**
   * Extract PDF text preserving column layout via pdfjs text positions.
   * pdf-parse glues columns together ("1OG149ROYAL BEAUTY - S19059010..."),
   * so we group text items into rows by y-coordinate and columns by x.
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

        // Group items into rows by y (PDF y grows upward -> sort descending)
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
   * Parse an uploaded file buffer (used by creditNoteController).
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
          logger.warn('pdfjs extraction failed, falling back to pdf-parse:', e.message);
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
          logger.warn('pdfjs extraction failed, falling back to pdf-parse:', e.message);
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
   * Validate parsed credit note data (same contract as the legacy parser).
   * @returns {{ isValid: boolean, errors: string[] }}
   */
  validateParsedData(parsedData) {
    const errors = [];

    if (!parsedData.creditNotes || parsedData.creditNotes.length === 0) {
      errors.push('No credit notes found in document');
      return { isValid: false, errors };
    }

    parsedData.creditNotes.forEach((creditNote, cnIndex) => {
      if (!creditNote.date) {
        errors.push(`Credit Note ${cnIndex + 1}: Date not found`);
      }

      if (!creditNote.creditNoteNumber) {
        errors.push(`Credit Note ${cnIndex + 1}: Credit note number not found`);
      }

      if (!creditNote.items || creditNote.items.length === 0) {
        errors.push(`Credit Note ${cnIndex + 1}: No items found`);
      }

      creditNote.items?.forEach((item, index) => {
        if (!item.itemCode) {
          errors.push(`Credit Note ${cnIndex + 1}, Item ${index + 1}: Item code missing`);
        }

        const qty = parseFloat(item.quantity);
        if (isNaN(qty) || qty < 0) {
          errors.push(`Credit Note ${cnIndex + 1}, Item ${index + 1}: Invalid quantity (${item.quantity})`);
        }

        if (item.rtd !== undefined && item.rtd !== null && isNaN(parseFloat(item.rtd))) {
          errors.push(`Credit Note ${cnIndex + 1}, Item ${index + 1}: Invalid RTD value (${item.rtd})`);
        }
      });
    });

    return {
      isValid: errors.length === 0,
      errors
    };
  }
}

module.exports = CreditNoteParser;
module.exports.classifyReason = classifyReason;
module.exports.REASON_PATTERNS = REASON_PATTERNS;
