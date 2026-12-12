const db = require('../config/database');
const { resolveStoreId } = require('../utils/storeScope');
const { parseRosReceiptPDF, parseRosReceiptPDFFromBuffer } = require('../utils/rosReceiptParser');
const { getDemoData } = require('../middleware/demoMode');
const { istMonth } = require('../utils/businessDates');

// Get all ROS receipts with optional month filter
const getAllRosReceipts = async (req, res) => {
  try {
    const { month } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    // Return demo data if demo user
    if (req.isDemo) {
      const demoRosReceipts = getDemoData('rosReceipts');
      const filteredReceipts = month ? demoRosReceipts.filter(receipt => {
        const monthStr = istMonth(receipt.receipt_date); // YYYY-MM
        return monthStr === month;
      }) : demoRosReceipts;
      
      const rosReceipts = filteredReceipts.map(row => ({
        id: row.id,
        receiptNumber: row.receipt_number,
        receiptDate: row.receipt_date,
        receivedFrom: row.received_from,
        totalAmount: parseFloat(row.total_amount),
        paymentMethod: row.payment_method,
        bills: row.bills,
        fileName: row.file_name,
        originalName: row.original_name,
        createdAt: row.created_at
      }));
      
      return res.json({
        success: true,
        rosReceipts
      });
    }
    
    let query = `
      SELECT 
        id,
        receipt_number,
        receipt_date,
        received_from,
        total_amount,
        payment_method,
        bills,
        file_name,
        original_name,
        created_at
      FROM ros_receipts
      WHERE store_id = ?
    `;
    
    const params = [storeId];
    
    if (month) {
      query += ` AND DATE_FORMAT(receipt_date, '%Y-%m') = ?`;
      params.push(month);
    }
    
    query += ` ORDER BY receipt_date DESC, created_at DESC`;
    
    const [rows] = await db.execute(query, params);
    
    console.log('ROS receipts raw data:', rows);
    
    const rosReceipts = rows.map(row => {
      let totalAmount = parseFloat(row.total_amount) || 0;
      
      // If total_amount is 0 or null, calculate from bills
      if (totalAmount === 0 && row.bills) {
        try {
          const bills = typeof row.bills === 'string' ? JSON.parse(row.bills) : row.bills;
          if (Array.isArray(bills)) {
            totalAmount = bills.reduce((sum, bill) => sum + (parseFloat(bill.amount) || 0), 0);
          }
        } catch (e) {
          console.warn('Error parsing bills for total amount calculation:', e);
        }
      }
      
      return {
        id: row.id,
        receiptNumber: row.receipt_number,
        receiptDate: row.receipt_date,
        receivedFrom: row.received_from,
        totalAmount,
        paymentMethod: row.payment_method,
        bills: typeof row.bills === 'string' ? JSON.parse(row.bills) : row.bills,
        fileName: row.file_name,
        originalName: row.original_name,
        createdAt: row.created_at
      };
    });
    
    res.json({
      success: true,
      rosReceipts
    });
  } catch (error) {
    console.error('Error fetching ROS receipts:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get ROS receipt by ID
const getRosReceiptById = async (req, res) => {
  try {
    const { id } = req.params;
    
    // Return demo data if demo user
    if (req.isDemo) {
      const demoRosReceipts = getDemoData('rosReceipts');
      const receipt = demoRosReceipts.find(r => r.id === parseInt(id));
      
      if (!receipt) {
        return res.status(404).json({ success: false, error: 'ROS receipt not found' });
      }
      
      const rosReceipt = {
        id: receipt.id,
        receiptNumber: receipt.receipt_number,
        receiptDate: receipt.receipt_date,
        receivedFrom: receipt.received_from,
        totalAmount: parseFloat(receipt.total_amount),
        paymentMethod: receipt.payment_method,
        bills: receipt.bills,
        fileName: receipt.file_name,
        originalName: receipt.original_name,
        createdAt: receipt.created_at
      };
      
      return res.json({
        success: true,
        rosReceipt
      });
    }
    
    const query = `
      SELECT 
        id,
        receipt_number,
        receipt_date,
        received_from,
        total_amount,
        payment_method,
        bills,
        file_name,
        original_name,
        created_at
      FROM ros_receipts
      WHERE id = ? AND store_id = ?
    `;
    
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const [rows] = await db.execute(query, [id, storeId]);
    
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: 'ROS receipt not found' });
    }
    
    const receipt = rows[0];
    const rosReceipt = {
      id: receipt.id,
      receiptNumber: receipt.receipt_number,
      receiptDate: receipt.receipt_date,
      receivedFrom: receipt.received_from,
      totalAmount: parseFloat(receipt.total_amount),
      paymentMethod: receipt.payment_method,
      bills: typeof receipt.bills === 'string' ? JSON.parse(receipt.bills) : receipt.bills,
      fileName: receipt.file_name,
      originalName: receipt.original_name,
      createdAt: receipt.created_at
    };
    
    res.json({
      success: true,
      rosReceipt
    });
  } catch (error) {
    console.error('Error fetching ROS receipt:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Upload and parse ROS receipt
const uploadRosReceipt = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }
    
    // Cloudinary provides file info in req.file
    const cloudinaryFile = req.file;
    const fileName = cloudinaryFile.filename;
    const originalName = cloudinaryFile.originalname;
    const cloudinaryUrl = cloudinaryFile.path; // Cloudinary URL
    const publicId = cloudinaryFile.public_id; // Cloudinary public ID

    console.log('ROS Receipt uploaded to Cloudinary:', {
      fileName,
      originalName,
      cloudinaryUrl,
      publicId
    });
    
    // Download file from Cloudinary for parsing
    const { downloadFileFromCloudinary } = require('../utils/cloudinary');
    const actualPublicId = publicId || fileName;
    console.log('Using public_id for download:', actualPublicId);
    const fileBuffer = await downloadFileFromCloudinary(actualPublicId);
    
    // Parse the ROS receipt PDF using buffer
    const parsedData = await parseRosReceiptPDFFromBuffer(fileBuffer);
    
    if (!parsedData.success) {
      return res.status(400).json({ success: false, error: parsedData.error });
    }
    
    // Check if receipt already exists (scoped to this store)
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id || 1;
    const existingQuery = `SELECT id FROM ros_receipts WHERE receipt_number = ? AND store_id = ?`;
    const [existingRows] = await db.execute(existingQuery, [parsedData.data.receipt_number, storeId]);
    
    if (existingRows.length > 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'ROS receipt with this number already exists' 
      });
    }
    
    // Insert ROS receipt
    const insertQuery = `
      INSERT INTO ros_receipts (
        receipt_number, receipt_date, received_from, total_amount, 
        payment_method, bills, file_name, original_name, cloudinary_url, cloudinary_public_id, store_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    
    const [result] = await db.execute(insertQuery, [
      parsedData.data.receipt_number,
      parsedData.data.receipt_date,
      parsedData.data.received_from,
      parsedData.data.total_amount,
      parsedData.data.payment_method,
      JSON.stringify(parsedData.data.bills),
      fileName,
      originalName,
      cloudinaryUrl,
      actualPublicId,
      storeId
    ]);
    
    const rosReceiptId = result.insertId;
    
    // Process bills and update invoice/credit note statuses
    await processBillsAndUpdateStatuses(rosReceiptId, parsedData.data.bills);

    // Reconcile: clear any pending invoice/CN whose number appeared in ANY of
    // this store's ROS receipts (covers bills uploaded before the invoice/CN)
    const reconciled = await reconcileClearedStatuses(storeId);
    if (reconciled.invoices || reconciled.creditNotes) {
      console.log(`Status reconciliation for store ${storeId}: ${reconciled.invoices} invoices, ${reconciled.creditNotes} credit notes cleared`);
    }
    
    res.json({
      success: true,
      message: 'ROS receipt uploaded and processed successfully',
      rosReceiptId,
      data: parsedData.data
    });
    
  } catch (error) {
    console.error('Error uploading ROS receipt:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Process bills and update invoice/credit note statuses
const escapeLike = (s) => String(s).replace(/[\\%_]/g, c => '\\' + c);
const toDateStr = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
};

// Wrapped bill serials lose their last 1-3 digits in PDF extraction, e.g. a
// ROS bill "MU2526/CN/6100" really means existing doc "MU2526/CN/61001".
// Before auto-creating a duplicate, look for a doc with the same series head,
// a serial that is a 1-3 digit prefix-extension of the bill's serial (either
// direction - the parse can also gain spurious digits), the same date, and an
// amount within Rs.1. A qualifying doc is cleared instead of duplicated.
// Runs in one transaction with FOR UPDATE gap locks so two receipts processed
// concurrently can't both auto-create the same near-number.
const fuzzyClearOrCreateBillDoc = async ({
  table, numCol, dateCol, amtCol, itemType, storeId,
  billNo, billDate, amount, rosReceiptId, insertSql, insertParams,
}) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const m = String(billNo).match(/^(.*?)(\d+)$/);
    const head = m ? m[1] : String(billNo);
    const serial = m ? m[2] : '';
    const likePrefix = escapeLike(head + serial.slice(0, Math.max(1, serial.length - 3))) + '%';

    // Credit notes store gross in net_value/gross_value; the ROS bill amount is
    // the RECEIVABLE (gross - sum(item.total * rtd%)). CNs can also be split
    // into multiple rows per return date, so group by number and sum.
    const isCN = table === 'credit_notes';
    const [cands] = isCN
      ? await conn.execute(
          `SELECT id, credit_note_number AS num, date AS doc_date, gross_value, net_value, items
           FROM credit_notes WHERE store_id = ? AND credit_note_number LIKE ? FOR UPDATE`,
          [storeId, likePrefix]
        )
      : await conn.execute(
          `SELECT id, ${numCol} AS num, ${dateCol} AS doc_date, ${amtCol} AS doc_amt
           FROM ${table} WHERE store_id = ? AND ${numCol} LIKE ? FOR UPDATE`,
          [storeId, likePrefix]
        );

    const cnReceivable = (c) => {
      const gross = Number(c.gross_value ?? c.net_value) || 0;
      const items = typeof c.items === 'string' ? JSON.parse(c.items || '[]') : (c.items || []);
      const loss = items.reduce((s, it) => s + (Number(it.total) || 0) * (Number(it.rtd) || 0) / 100, 0);
      return gross - loss;
    };

    // matchable units: invoices -> one per row; CNs -> one per credit_note_number
    const units = new Map();
    for (const c of cands) {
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

    const bd = toDateStr(billDate);
    const ba = Number(amount);
    const qual = [...units.values()]
      .map(c => {
        const cm = String(c.num || '').match(/^(.*?)(\d+)$/);
        if (!cm || cm[1] !== head) return null;
        const d = serial, e = cm[2];
        const related = (d.startsWith(e) && d.length - e.length >= 1 && d.length - e.length <= 3)
          || (e.startsWith(d) && e.length - d.length >= 1 && e.length - d.length <= 3);
        if (!related) return null;
        const cd = toDateStr(c.doc_date);
        if (bd && cd && bd !== cd) return null;           // dates must match
        const ca = Number(c.amt);
        if (Number.isFinite(ba) && ba > 0 && Number.isFinite(ca) && ca > 0 && Math.abs(ba - ca) > 1) return null;
        return { c, diff: Math.abs(d.length - e.length) };
      })
      .filter(Boolean)
      .sort((a, b) => a.diff - b.diff);

    if (qual.length) {
      const doc = qual[0].c;
      await conn.execute(`UPDATE ${table} SET status = 'cleared' WHERE id IN (${doc.ids.map(() => '?').join(',')}) AND store_id = ?`, [...doc.ids, storeId]);
      await conn.execute(
        `INSERT INTO ros_receipt_cleared_items (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) VALUES (?, ?, ?, ?, ?, ?)`,
        [rosReceiptId, itemType, doc.ids[0], doc.num, Number.isFinite(ba) && ba > 0 ? ba : 0, storeId]
      );
      await conn.commit();
      console.log(`Fuzzy-matched bill ${billNo} -> existing ${doc.num} (id ${doc.ids[0]}) instead of auto-creating`);
      return { matched: true, id: doc.ids[0] };
    }

    // No near-match: auto-create inside the same locked transaction
    let newId = null;
    try {
      const [ins] = await conn.execute(insertSql, insertParams);
      newId = ins.insertId;
    } catch (insErr) {
      if (insErr.code !== 'ER_DUP_ENTRY') throw insErr;
      const [existing] = await conn.execute(
        `SELECT id FROM ${table} WHERE ${numCol} = ? AND store_id = ? LIMIT 1`,
        [billNo, storeId]
      );
      if (existing.length) newId = existing[0].id;
    }
    if (newId) {
      try {
        await conn.execute(
          `INSERT INTO ros_receipt_cleared_items (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) VALUES (?, ?, ?, ?, ?, ?)`,
          [rosReceiptId, itemType, newId, billNo, Number.isFinite(ba) && ba > 0 ? ba : 0, storeId]
        );
      } catch (e) {
        console.warn(`cleared_items insert for ${itemType} ${billNo}: ${e.message}`);
      }
    }
    await conn.commit();
    return { created: true, id: newId };
  } catch (e) {
    try { await conn.rollback(); } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }
};

const processBillsAndUpdateStatuses = async (rosReceiptId, bills) => {
  try {
    console.log(`Processing ${bills.length} bills for ROS receipt ${rosReceiptId}`);

    // Scope all clearing updates to the receipt's own store
    const [receiptRows] = await db.execute('SELECT store_id, receipt_number, receipt_date, received_from FROM ros_receipts WHERE id = ?', [rosReceiptId]);
    const receipt = receiptRows[0] || {};
    const storeId = receipt.store_id || null;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    const receiptNumber = receipt.receipt_number || null;
    const receiptDate = receipt.receipt_date || null;
    const receivedFrom = receipt.received_from || 'ROS Receipt';
    
    for (const bill of bills) {
      // Sanitize: bill_number must be a plausible doc number, amount must be
      // a sane positive number. Glued bill+amount parses (6-digit serials)
      // previously produced huge amounts that overflowed DECIMAL(10,2).
      const billNo = typeof bill?.bill_number === 'string' ? bill.bill_number.trim() : '';
      const rawAmount = Number(bill?.amount);
      const amount = Number.isFinite(rawAmount) && rawAmount > 0 && rawAmount < 10000000 ? rawAmount : null;

      if (!billNo || billNo.length > 50 || !/\d{3,}/.test(billNo)) {
        console.warn(`Skipping malformed bill entry: ${JSON.stringify(bill)}`);
        continue;
      }
      if (amount === null) {
        console.warn(`Bill ${billNo} has missing/invalid amount (${bill?.amount}), matching by number only`);
      }

      const { doc_type, bill_date } = bill;
      const billDate = bill_date || receiptDate;
      console.log(`Processing bill: ${doc_type} - ${billNo} - ${amount}`);

      if (doc_type === 'SR') {
        // Update invoice status - try multiple matching strategies
        // Strategy 1: Exact match by invoice number and amount
        let invoiceQuery = `
          UPDATE invoices 
          SET status = 'cleared' 
          WHERE invoice_number = ? AND ABS(total_amount - ?) < 0.01${storeFilter}
        `;
        let invoiceResult = amount !== null
          ? (await db.execute(invoiceQuery, [billNo, amount, ...storeParams]))[0]
          : { affectedRows: 0 };
        
        // Strategy 2: Match by invoice number only (if amount doesn't match)
        if (invoiceResult.affectedRows === 0) {
          invoiceQuery = `
            UPDATE invoices 
            SET status = 'cleared' 
            WHERE invoice_number = ?${storeFilter}
          `;
          [invoiceResult] = await db.execute(invoiceQuery, [billNo, ...storeParams]);
        }
        
        // Strategy 3: Match by trailing serial (e.g. '/47365' or '/123456')
        if (invoiceResult.affectedRows === 0) {
          const serialMatch = billNo.match(/(\d{4,})\s*$/);
          if (serialMatch) {
            invoiceQuery = `
              UPDATE invoices 
              SET status = 'cleared' 
              WHERE invoice_number LIKE ?${storeFilter}
            `;
            [invoiceResult] = await db.execute(invoiceQuery, [`%/${serialMatch[1]}`, ...storeParams]);
          }
        }
        
        console.log(`Invoice update result: ${invoiceResult.affectedRows} rows affected`);
        
        if (invoiceResult.affectedRows > 0) {
          // Get the actual invoice ID that was updated (same match cascade)
          const serialMatch = billNo.match(/(\d{4,})\s*$/);
          let [invoiceIdResult] = await db.execute(
            `SELECT id FROM invoices WHERE invoice_number = ?${storeFilter} LIMIT 1`,
            [billNo, ...storeParams]
          );
          if (invoiceIdResult.length === 0 && serialMatch) {
            [invoiceIdResult] = await db.execute(
              `SELECT id FROM invoices WHERE invoice_number LIKE ?${storeFilter} LIMIT 1`,
              [`%/${serialMatch[1]}`, ...storeParams]
            );
          }
          
          if (invoiceIdResult.length > 0) {
            // Record the clearing with the actual invoice ID
            const clearQuery = `
              INSERT INTO ros_receipt_cleared_items 
              (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) 
              VALUES (?, 'invoice', ?, ?, ?, ?)
            `;
            await db.execute(clearQuery, [rosReceiptId, invoiceIdResult[0].id, billNo, amount !== null ? amount : 0, storeId]);
            console.log(`Recorded clearing for invoice: ${billNo}`);
          }
        } else {
          // No matching invoice - fuzzy-check for a wrapped-serial near-match
          // first, else auto-create so sales include it (no item detail).
          const res = await fuzzyClearOrCreateBillDoc({
            table: 'invoices', numCol: 'invoice_number', dateCol: 'invoice_date',
            amtCol: 'total_amount', itemType: 'invoice', storeId,
            billNo, billDate, amount, rosReceiptId,
            insertSql: `INSERT INTO invoices (invoice_number, invoice_date, store, customer_name, total_amount, status, file_reference, store_id, created_at)
               VALUES (?, ?, ?, ?, ?, 'cleared', ?, ?, NOW())`,
            insertParams: [billNo, billDate, receivedFrom, receivedFrom, amount !== null ? amount : 0, receiptNumber, storeId],
          });
          if (res.created) console.log(`Auto-created invoice ${billNo} (id ${res.id}) from ROS receipt ${receiptNumber}`);
          else if (!res.matched) console.warn(`Auto-create invoice ${billNo} failed`);
        }
      } else if (doc_type === 'CN') {
        // Update credit note status - try multiple matching strategies
        // Strategy 1: Exact match by credit note number
        let creditNoteQuery = `
          UPDATE credit_notes 
          SET status = 'cleared' 
          WHERE credit_note_number = ?${storeFilter}
        `;
        let [creditNoteResult] = await db.execute(creditNoteQuery, [billNo, ...storeParams]);
        
        // Strategy 2: Match by trailing serial
        if (creditNoteResult.affectedRows === 0) {
          const serialMatch = billNo.match(/(\d{4,})\s*$/);
          if (serialMatch) {
            creditNoteQuery = `
              UPDATE credit_notes 
              SET status = 'cleared' 
              WHERE credit_note_number LIKE ?${storeFilter}
            `;
            [creditNoteResult] = await db.execute(creditNoteQuery, [`%/${serialMatch[1]}`, ...storeParams]);
          }
        }
        
        console.log(`Credit note update result: ${creditNoteResult.affectedRows} rows affected`);
        
        if (creditNoteResult.affectedRows > 0) {
          // Get the actual credit note ID that was updated
          const serialMatch = billNo.match(/(\d{4,})\s*$/);
          let [creditNoteIdResult] = await db.execute(
            `SELECT id FROM credit_notes WHERE credit_note_number = ?${storeFilter} LIMIT 1`,
            [billNo, ...storeParams]
          );
          if (creditNoteIdResult.length === 0 && serialMatch) {
            [creditNoteIdResult] = await db.execute(
              `SELECT id FROM credit_notes WHERE credit_note_number LIKE ?${storeFilter} LIMIT 1`,
              [`%/${serialMatch[1]}`, ...storeParams]
            );
          }
          
          if (creditNoteIdResult.length > 0) {
            // Record the clearing with the actual credit note ID
            const clearQuery = `
              INSERT INTO ros_receipt_cleared_items 
              (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) 
              VALUES (?, 'credit_note', ?, ?, ?, ?)
            `;
            await db.execute(clearQuery, [rosReceiptId, creditNoteIdResult[0].id, billNo, amount !== null ? amount : 0, storeId]);
            console.log(`Recorded clearing for credit note: ${billNo}`);
          }
        } else {
          // No matching credit note - fuzzy-check for a wrapped-serial
          // near-match first, else auto-create so returns include it.
          const res = await fuzzyClearOrCreateBillDoc({
            table: 'credit_notes', numCol: 'credit_note_number', dateCol: 'date',
            amtCol: 'net_value', itemType: 'credit_note', storeId,
            billNo, billDate, amount, rosReceiptId,
            insertSql: `INSERT INTO credit_notes
               (credit_note_number, date, return_date, receiver_name, receiver_gstin, reason,
                total_items, gross_value, net_value, file_name, original_name, items, status, store_id, created_at)
               VALUES (?, ?, ?, ?, NULL, 'ROS RECEIPT', 0, ?, ?, ?, ?, '[]', 'cleared', ?, NOW())`,
            insertParams: [billNo, billDate, billDate, receivedFrom, amount !== null ? amount : 0, amount !== null ? amount : 0, receiptNumber, receiptNumber, storeId],
          });
          if (res.created) console.log(`Auto-created credit note ${billNo} (id ${res.id}) from ROS receipt ${receiptNumber}`);
          else if (!res.matched) console.warn(`Auto-create credit note ${billNo} failed`);
        }
      } else {
        console.warn(`Skipping bill ${billNo}: unrecognized doc_type '${doc_type}' (expected SR or CN)`);
      }
    }
    
    console.log(`Completed processing bills for ROS receipt ${rosReceiptId}`);
  } catch (error) {
    console.error('Error processing bills:', error);
    throw error;
  }
};

// Reconcile statuses: any invoice/credit_note still 'pending' whose number
// appears in ANY of this store's ROS receipts gets marked 'cleared' and the
// clearing is recorded. Runs after every ROS upload so history self-heals.
const reconcileClearedStatuses = async (storeId) => {
  const result = { invoices: 0, creditNotes: 0 };
  if (!storeId) return result;

  try {
    const [receipts] = await db.execute(
      'SELECT id, receipt_number, receipt_date, bills FROM ros_receipts WHERE store_id = ?',
      [storeId]
    );

    // Index every bill ever seen: exact bill_number + tolerant prefix:serial key
    const serialKeyOf = (no) => {
      const m = String(no || '').match(/^([A-Za-z]+).*?(\d{4,})\s*$/);
      return m ? `${m[1].toUpperCase()}:${m[2]}` : null;
    };
    const idx = { SR: { exact: new Map(), serial: new Map() }, CN: { exact: new Map(), serial: new Map() } };
    const put = (type, bill, receipt) => {
      const no = typeof bill?.bill_number === 'string' ? bill.bill_number.trim() : '';
      if (!no || no.length > 50) return;
      const amt = Number(bill?.amount);
      const info = {
        amount: Number.isFinite(amt) && amt > 0 && amt < 10000000 ? amt : 0,
        receiptId: receipt.id,
      };
      const bucket = idx[type];
      if (!bucket) return;
      if (!bucket.exact.has(no)) bucket.exact.set(no, info);
      const sk = serialKeyOf(no);
      if (sk && !bucket.serial.has(sk)) bucket.serial.set(sk, info);
    };

    for (const receipt of receipts) {
      let bills;
      try {
        bills = typeof receipt.bills === 'string' ? JSON.parse(receipt.bills) : receipt.bills;
      } catch { continue; }
      if (!Array.isArray(bills)) continue;
      for (const bill of bills) {
        const t = String(bill?.doc_type || '').toUpperCase();
        if (t === 'SR' || t === 'CN') put(t, bill, receipt);
      }
    }

    const clearPending = async (table, numberCol, type) => {
      const bucket = idx[type];
      const [rows] = await db.execute(
        `SELECT id, ${numberCol} AS num FROM ${table} WHERE store_id = ? AND COALESCE(status, 'pending') != 'cleared'`,
        [storeId]
      );
      let cleared = 0;
      for (const row of rows) {
        const sk = serialKeyOf(row.num);
        const info = bucket.exact.get(row.num) || (sk ? bucket.serial.get(sk) : null);
        if (!info) continue;
        await db.execute(
          `UPDATE ${table} SET status = 'cleared' WHERE id = ? AND store_id = ?`,
          [row.id, storeId]
        );
        try {
          await db.execute(
            `INSERT INTO ros_receipt_cleared_items (ros_receipt_id, item_type, item_id, bill_number, amount, store_id)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE amount = VALUES(amount)`,
            [info.receiptId, type === 'SR' ? 'invoice' : 'credit_note', row.id, row.num, info.amount, storeId]
          );
        } catch (e) {
          console.warn(`reconcile cleared_items insert failed for ${table} ${row.num}: ${e.message}`);
        }
        cleared++;
      }
      return cleared;
    };

    result.invoices = await clearPending('invoices', 'invoice_number', 'SR');
    result.creditNotes = await clearPending('credit_notes', 'credit_note_number', 'CN');
  } catch (error) {
    console.error('Error reconciling cleared statuses:', error);
  }
  return result;
};

// Preview ROS receipt (parse without saving)
const previewRosReceipt = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }
    
    console.log('ROS Receipt preview - req.file:', {
      filename: req.file.filename,
      originalname: req.file.originalname,
      path: req.file.path,
      public_id: req.file.public_id,
      url: req.file.url
    });
    
    // Download file from Cloudinary for parsing
    const { downloadFileFromCloudinary } = require('../utils/cloudinary');
    const publicId = req.file.public_id || req.file.filename;
    console.log('Using public_id:', publicId);
    
    const fileBuffer = await downloadFileFromCloudinary(publicId);
    
    // Parse the ROS receipt PDF using buffer
    const parsedData = await parseRosReceiptPDFFromBuffer(fileBuffer);
    
    if (!parsedData.success) {
      return res.status(400).json({ success: false, error: parsedData.error });
    }
    
    res.json({
      success: true,
      data: parsedData.data
    });
    
  } catch (error) {
    console.error('Error previewing ROS receipt:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = {
  processBillsAndUpdateStatuses,
  reconcileClearedStatuses,
  getAllRosReceipts,
  getRosReceiptById,
  uploadRosReceipt,
  previewRosReceipt
};
