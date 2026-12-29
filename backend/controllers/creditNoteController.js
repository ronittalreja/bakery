// File: backend/controllers/creditNoteController.js
const CreditNoteParser = require('../utils/creditNoteParser');
const { parsePdf } = require('../utils/parsePool');
const returnsController = require('./returnsController');
const db = require('../config/database');
const logger = require('../utils/logger').createLogger('credit-notes');
const { creditNoteUpload, downloadFileFromCloudinary, getFileUrl } = require('../utils/cloudinary');
const { istDateString, istToday } = require('../utils/businessDates');
const { resolveStoreId, isAdminUser } = require('../utils/storeScope');
const salesCache = require('../utils/salesCache');

// Middleware for file upload using Cloudinary
const uploadMiddleware = creditNoteUpload.single('file');

// Upload credit note file
const uploadCreditNote = (req, res) => {
  uploadMiddleware(req, res, (err) => {
    if (err) {
      logger.error('Multer error:', err);
      logger.error('Multer error details:', {
        message: err.message,
        code: err.code,
        field: err.field
      });
      return res.status(400).json({ success: false, error: err.message });
    }
    uploadCreditNoteHandler(req, res);
  });
};

const uploadCreditNoteHandler = async (req, res) => {
  try {
    // Admins may upload on behalf of another store via body.store_id; store users are locked to their own
    const effectiveStoreId = resolveStoreId(req, req.body.store_id) || req.user?.store_id;
    if (!effectiveStoreId) {
      return res.status(400).json({ success: false, error: 'Store context required' });
    }
    
    if (!req.file) {
      logger.debug('❌ No file uploaded');
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    // Handle file buffer the same way as invoice controller
    const cloudinaryFile = req.file;
    const fileName = cloudinaryFile.filename;
    const originalName = cloudinaryFile.originalname;
    const cloudinaryUrl = cloudinaryFile.path; // Cloudinary URL
    const publicId = cloudinaryFile.public_id; // Cloudinary public ID

    logger.debug('File uploaded to Cloudinary:', {
      fileName,
      originalName,
      cloudinaryUrl,
      publicId
    });

    // Define actualPublicId in the broader scope
    let actualPublicId = publicId || fileName;

    // With Cloudinary, we get req.file.path (Cloudinary URL) instead of buffer
    let fileBuffer;
    if (req.file.buffer) {
      // If we have a buffer (memory storage), use it directly
      fileBuffer = req.file.buffer;
      if (!Buffer.isBuffer(fileBuffer)) {
        fileBuffer = Buffer.from(fileBuffer);
      }
      logger.debug('✅ Using file buffer directly, length:', fileBuffer.length);
    } else if (req.file.path) {
      // If we have a Cloudinary path, download the file
      logger.debug('Downloading file from Cloudinary:', req.file.path);
      logger.debug('Public ID:', req.file.public_id);
      
      // If still no public_id, try to extract from path
      if (!actualPublicId && cloudinaryUrl) {
        // Extract public_id from Cloudinary URL patterns
        const patterns = [
          /\/v\d+\/(.+?)\.pdf$/,  // Standard: /v1234567890/folder/file.pdf
          /\/monginis\/credit-notes\/(.+?)\.pdf$/,  // Custom folder
          /https:\/\/res\.cloudinary\.com\/[^\/]+\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Full URL
          /\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Alternative path
          /\/upload\/v\d+\/(.+?)\.pdf$/  // Another alternative
        ];
        
        for (const pattern of patterns) {
          const match = cloudinaryUrl.match(pattern);
          if (match) {
            actualPublicId = match[1];
            logger.debug('✅ Extracted public_id using pattern:', pattern.toString(), '->', actualPublicId);
            break;
          }
        }
      }
      
      // Last resort: use original filename without extension
      if (!actualPublicId && originalName) {
        actualPublicId = originalName.replace(/\.[^/.]+$/, "");
        logger.debug('Using original filename as public_id:', actualPublicId);
      }
      
      logger.debug('Using public_id for download:', actualPublicId);
      
      if (!actualPublicId) {
        logger.error('No public_id found. File object:', {
          cloudinaryUrl,
          publicId,
          fileName,
          originalName
        });
        return res.status(400).json({ 
          success: false, 
          error: 'Could not determine Cloudinary public_id for file download' 
        });
      }
      
      const { downloadFileFromCloudinary } = require('../utils/cloudinary');
      fileBuffer = await downloadFileFromCloudinary(actualPublicId);
    } else {
      return res.status(400).json({ 
        success: false, 
        error: 'No file buffer or Cloudinary path available' 
      });
    }
    
    // Parse the uploaded credit note using buffer (same as invoice and ROS receipt, on a worker thread)
    logger.debug('🔍 Starting credit note parsing...');
    const parsedData = await parsePdf({ kind: 'creditNote', buffer: fileBuffer, fileName: originalName });
    const parser = new CreditNoteParser(); // kept for validateParsedData (cheap, no parsing)
    
    logger.debug('📊 Parse result:', {
      success: parsedData.success,
      error: parsedData.error,
      creditNotesCount: parsedData.creditNotes?.length || 0
    });
    
    if (!parsedData.success) {
      logger.debug('❌ Parse failed:', parsedData.error);
      return res.status(400).json({ success: false, error: parsedData.error });
    }

    // Validate parsed data
    const validation = parser.validateParsedData(parsedData);
    if (!validation.isValid) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid credit note format',
        validationErrors: validation.errors
      });
    }

    // Store each credit note in the database (now split by return date)
    logger.debug('📊 Starting to store credit notes in database...');
    logger.debug('Number of credit notes to process:', parsedData.creditNotes.length);
    
    // First, let's test the database connection
    try {
      const [testQuery] = await db.execute('SELECT 1 as test');
      logger.debug('✅ Database connection test successful:', testQuery);
    } catch (error) {
      logger.error('❌ Database connection test failed:', error);
      return res.status(500).json({ success: false, error: 'Database connection failed' });
    }
    
    const storedCreditNotes = [];
    for (const creditNote of parsedData.creditNotes) {
      try {
        logger.debug(`Processing credit note: ${creditNote.creditNoteNumber}, date: ${creditNote.date}, return date: ${creditNote.returnDate}`);
        
        // Check if this specific credit note + date combination already exists
        logger.debug('Checking for existing credit note with:', {
          creditNoteNumber: creditNote.creditNoteNumber,
          date: creditNote.date,
          dateType: typeof creditNote.date
        });
        
        // First, let's check what's actually in the database
        const [allCreditNotes] = await db.execute('SELECT credit_note_number, date FROM credit_notes');
        const [countResult] = await db.execute('SELECT COUNT(*) as total FROM credit_notes');
        logger.debug('Total credit notes in database:', countResult[0].total);
        logger.debug('All existing credit notes in database:', allCreditNotes);
        
        // Let's also check the table structure
        const [tableStructure] = await db.execute('DESCRIBE credit_notes');
        logger.debug('Credit notes table structure:', tableStructure);
        
        const storeId = effectiveStoreId;

        // ROS receipts auto-create header-only stubs (reason='ROS RECEIPT',
        // no items, no file) when a bill arrives before its credit-note PDF.
        // The real document is authoritative — drop the stub(s) for this
        // number so the parsed rows below replace them.
        // checkAndUpdateCreditNoteStatus (after insert) re-marks them
        // 'cleared' and re-links ros_receipt_cleared_items to the new ids.
        const [rosStubs] = await db.execute(
          `SELECT id FROM credit_notes WHERE credit_note_number = ? AND store_id = ? AND reason = 'ROS RECEIPT'`,
          [creditNote.creditNoteNumber, storeId]
        );
        if (rosStubs.length) {
          const stubIds = rosStubs.map(s => s.id);
          const ph = stubIds.map(() => '?').join(',');
          await db.execute(
            `DELETE FROM ros_receipt_cleared_items WHERE item_type = 'credit_note' AND item_id IN (${ph})`,
            stubIds
          );
          const [del] = await db.execute(
            `DELETE FROM credit_notes WHERE id IN (${ph}) AND store_id = ?`,
            [...stubIds, storeId]
          );
          if (del.affectedRows) {
            logger.debug(`Replaced ${del.affectedRows} ROS stub credit note(s) for ${creditNote.creditNoteNumber} with the real document`);
          }
        }

        const entryReturnDate = creditNote.returnDate || creditNote.date;
        const [existing] = await db.execute(
          'SELECT id, cloudinary_url FROM credit_notes WHERE credit_note_number = ? AND date = ? AND store_id = ? AND DATE(COALESCE(return_date, date)) = ?',
          [creditNote.creditNoteNumber, creditNote.date, storeId, entryReturnDate]
        );
        
        logger.debug('Query result for existing credit notes:', {
          query: 'SELECT id, cloudinary_url FROM credit_notes WHERE credit_note_number = ? AND date = ?',
          params: [creditNote.creditNoteNumber, creditNote.date],
          resultCount: existing.length,
          results: existing
        });
        
        if (existing.length > 0) {
          // Check if it's from the same Cloudinary file
          const existingCloudinaryUrl = existing[0].cloudinary_url;
          if (existingCloudinaryUrl === cloudinaryUrl) {
            // Same PDF, same credit note number, same return date - this is expected for split entries
            logger.debug(`Credit note ${creditNote.creditNoteNumber} with return date ${creditNote.returnDate || creditNote.date} already exists from same file, skipping...`);
            storedCreditNotes.push({
              creditNoteNumber: creditNote.creditNoteNumber,
              returnDate: creditNote.returnDate,
              success: false,
              skipped: true,
              error: 'already exists in this PDF'
            });
            continue;
          } else {
            // Different PDF file, same credit note number/date/return date - reject just this entry, keep processing the rest
            logger.debug(`Credit note ${creditNote.creditNoteNumber} (return ${entryReturnDate}) already exists from a different file, skipping...`);
            storedCreditNotes.push({
              creditNoteNumber: creditNote.creditNoteNumber,
              returnDate: creditNote.returnDate,
              success: false,
              error: 'already exists from a different file'
            });
            continue;
          }
        }

        logger.debug('Inserting credit note into database with data:', {
          creditNoteNumber: creditNote.creditNoteNumber,
          date: creditNote.date,
          returnDate: creditNote.returnDate || creditNote.date,
          receiverName: creditNote.receiver?.name || 'Unknown',
          receiverGstin: creditNote.receiver?.gstin || 'Unknown',
          reason: creditNote.isDebitNote ? 'DEBIT NOTE' : (creditNote.reason || 'EXPIRED GOODS'),
          totalItems: creditNote.totalItems || creditNote.items?.length || 0,
          grossValue: creditNote.totals?.grossValue || 0,
          netValue: creditNote.totals?.netValue || 0,
          fileName,
          originalName,
          cloudinaryUrl,
          actualPublicId: actualPublicId || 'NOT_DEFINED'
        });

        const [result] = await db.execute(`
          INSERT INTO credit_notes (
            credit_note_number, date, return_date, receiver_name, receiver_gstin, 
            reason, total_items, gross_value, net_value, 
            file_name, original_name, cloudinary_url, cloudinary_public_id, items, created_at, store_id,
            source, imap_uid, imap_message_id, imap_filename
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?)
        `, [
          creditNote.creditNoteNumber,
          creditNote.date, // Original credit note date
          creditNote.returnDate || creditNote.date, // Return date (item-specific)
          creditNote.receiver?.name || 'Unknown',
          creditNote.receiver?.gstin || 'Unknown',
          creditNote.isDebitNote ? 'DEBIT NOTE' : (creditNote.reason || 'EXPIRED GOODS'),
          creditNote.totalItems || creditNote.items?.length || 0,
          creditNote.totals?.grossValue || 0,
          creditNote.totals?.netValue || 0,
          fileName,
          originalName,
          cloudinaryUrl,
          actualPublicId,
          JSON.stringify(creditNote.items || []),
          effectiveStoreId,
          req.body?.source || null,
          req.body?.imap_uid || null,
          req.body?.imap_message_id || null,
          req.body?.imap_filename || null
        ]);

        logger.debug('✅ Credit note inserted successfully with ID:', result.insertId);
        logger.debug('✅ Inserted credit note details:', {
          id: result.insertId,
          creditNoteNumber: creditNote.creditNoteNumber,
          date: creditNote.date,
          returnDate: creditNote.returnDate
        });

        // Check if this credit note exists in any ROS receipt (reverse logic)
        await checkAndUpdateCreditNoteStatus(result.insertId, creditNote.creditNoteNumber, effectiveStoreId);

        storedCreditNotes.push({
          id: result.insertId,
          creditNoteNumber: creditNote.creditNoteNumber,
          returnDate: creditNote.returnDate,
          success: true
        });
      } catch (dbError) {
        logger.error(`❌ Database error for credit note ${creditNote.creditNoteNumber}:`, dbError);
        logger.error('Error details:', {
          message: dbError.message,
          code: dbError.code,
          errno: dbError.errno,
          sqlState: dbError.sqlState,
          sqlMessage: dbError.sqlMessage
        });
        
        storedCreditNotes.push({
          creditNoteNumber: creditNote.creditNoteNumber,
          returnDate: creditNote.returnDate,
          success: false,
          error: dbError.message || 'Failed to store credit note'
        });
      }
    }

    // Credit notes retroactively change sales for their ORIGINAL invoice
    // date (return_date - shelf_life), which can be any past date — clear
    // the store's whole memoized sales cache.
    salesCache.invalidateStore(effectiveStoreId);

    // Check if any credit notes were successfully stored
    const successfulUploads = storedCreditNotes.filter(cn => cn.success);
    const samePdfSkips = storedCreditNotes.filter(cn => cn.skipped);
    const failedUploads = storedCreditNotes.filter(cn => !cn.success && !cn.skipped);
    const differentPdfSkips = failedUploads.filter(cn => cn.error && cn.error.includes('already exists from a different file'));
    
    logger.debug('📊 Final upload results:', {
      totalStored: storedCreditNotes.length,
      successful: successfulUploads.length,
      failed: failedUploads.length,
      samePdfSkips: samePdfSkips.length,
      differentPdfSkips: differentPdfSkips.length,
      failedUploads: failedUploads.map(f => ({ creditNoteNumber: f.creditNoteNumber, error: f.error }))
    });
    
    // Auto-compare with returns for each successful upload
    const comparisonResults = [];
    if (successfulUploads.length > 0) {
      for (const creditNote of successfulUploads) {
        try {
          const returnDate = creditNote.returnDate;
          if (returnDate) {
            logger.debug(`Auto-comparing credit note ${creditNote.creditNoteNumber} for date ${returnDate}`);
            
            // Get pending returns for this date — scoped to this store so a
            // credit note can't consume/mutate another store's returns.
            const [pendingReturns] = await db.execute(`
              SELECT
                r.id,
                p.item_code,
                r.quantity,
                r.rtd,
                r.credit_status,
                r.return_date,
                r.type,
                p.name as product_name
              FROM returns r
              LEFT JOIN products p ON r.product_id = p.id
              WHERE r.credit_status = 'pending'
              AND r.store_id = ?
              AND DATE(r.return_date) = ?
              ORDER BY p.item_code, r.quantity
            `, [effectiveStoreId, returnDate]);
            
            // Get credit note items for this specific credit note
            const storeId = resolveStoreId(req, req.body?.store_id || req.query.store_id) || req.user?.store_id;
            const [creditNoteData] = await db.execute(`
              SELECT items FROM credit_notes WHERE id = ? AND store_id = ?
            `, [creditNote.id, storeId]);
            
            if (creditNoteData.length > 0) {
              const items = JSON.parse(creditNoteData[0].items);
              
              // Compare and update status
              const matches = [];
              const unmatchedReturns = [...pendingReturns];
              
              for (const returnItem of pendingReturns) {
                for (let i = items.length - 1; i >= 0; i--) {
                  const creditItem = items[i];
                  
                  // Check if item codes match
                  if (returnItem.item_code === creditItem.itemCode) {
                    // Check if RTD matches (GRM = 15.00, GVN = 0.00)
                    const returnRtd = parseFloat(returnItem.rtd);
                    const creditRtd = parseFloat(creditItem.rtd);
                    
                    if (returnRtd === creditRtd) {
                      // Check if quantities match
                      if (returnItem.quantity === creditItem.quantity) {
                        // Perfect match - update to received
                        await db.execute(
                          `UPDATE returns SET credit_status = 'received' WHERE id = ?`,
                          [returnItem.id]
                        );
                        matches.push({
                          returnId: returnItem.id,
                          itemCode: returnItem.item_code,
                          quantity: returnItem.quantity,
                          status: 'received'
                        });
                        unmatchedReturns.splice(unmatchedReturns.findIndex(r => r.id === returnItem.id), 1);
                        items.splice(i, 1);
                        break;
                      } else {
                        // Quantity mismatch - update to alert
                        await db.execute(
                          `UPDATE returns SET credit_status = 'alert' WHERE id = ?`,
                          [returnItem.id]
                        );
                        matches.push({
                          returnId: returnItem.id,
                          itemCode: returnItem.item_code,
                          returnQuantity: returnItem.quantity,
                          creditQuantity: creditItem.quantity,
                          status: 'alert'
                        });
                        unmatchedReturns.splice(unmatchedReturns.findIndex(r => r.id === returnItem.id), 1);
                        items.splice(i, 1);
                        break;
                      }
                    }
                  }
                }
              }
              
              // Update remaining unmatched returns to alert
              for (const unmatchedReturn of unmatchedReturns) {
                await db.execute(
                  `UPDATE returns SET credit_status = 'alert' WHERE id = ?`,
                  [unmatchedReturn.id]
                );
                matches.push({
                  returnId: unmatchedReturn.id,
                  itemCode: unmatchedReturn.item_code,
                  quantity: unmatchedReturn.quantity,
                  status: 'alert'
                });
              }
              
              comparisonResults.push({
                creditNoteNumber: creditNote.creditNoteNumber,
                returnDate,
                perfectMatches: matches.filter(m => m.status === 'received').length,
                alerts: matches.filter(m => m.status === 'alert').length,
                totalProcessed: matches.length
              });
              
              logger.debug(`Auto-comparison completed for ${creditNote.creditNoteNumber}: ${matches.filter(m => m.status === 'received').length} received, ${matches.filter(m => m.status === 'alert').length} alerts`);
            }
          }
        } catch (compareError) {
          logger.error(`Error auto-comparing credit note ${creditNote.creditNoteNumber}:`, compareError);
          comparisonResults.push({
            creditNoteNumber: creditNote.creditNoteNumber,
            returnDate: creditNote.returnDate,
            error: compareError.message
          });
        }
      }
    }
    
    let message = 'Credit note processed successfully';
    if (successfulUploads.length > 0) {
      message = `${successfulUploads.length} credit note entry(ies) uploaded successfully`;
      if (samePdfSkips.length > 0) {
        message += `, ${samePdfSkips.length} skipped (already processed from this PDF)`;
      }
      if (differentPdfSkips.length > 0) {
        message += `, ${differentPdfSkips.length} skipped (already exists from different PDF)`;
      }
      
      // Add comparison results to message
      const totalReceived = comparisonResults.reduce((sum, r) => sum + (r.perfectMatches || 0), 0);
      const totalAlerts = comparisonResults.reduce((sum, r) => sum + (r.alerts || 0), 0);
      if (totalReceived > 0 || totalAlerts > 0) {
        message += `. Auto-comparison: ${totalReceived} items marked as received, ${totalAlerts} items marked as alert`;
      }
    } else if (differentPdfSkips.length > 0) {
      message = 'Credit note already exists from a different PDF';
    } else if (samePdfSkips.length > 0) {
      message = 'All credit note entries from this PDF have already been processed';
    }
    
    res.json({ 
      success: true, 
      message,
      file: {
        fileName,
        originalName,
        path: cloudinaryUrl,
        size: req.file.size
      },
      storedCreditNotes,
      successfulUploads: successfulUploads.length,
      failedUploads: failedUploads.length,
      error: failedUploads.length > 0 ? failedUploads.map(f => f.error).join('; ') : null,
      comparisonResults,
      parsedData
    });
  } catch (error) {
    logger.error('❌ Error uploading credit note:', error);
    logger.error('Error stack:', error.stack);
    logger.error('Error details:', {
      message: error.message,
      name: error.name,
      code: error.code
    });
    res.status(500).json({ 
      success: false, 
      error: error.message,
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};

// Parse credit note from uploaded file
const parseCreditNote = (req, res) => {
  uploadMiddleware(req, res, (err) => {
    if (err) {
      logger.error('Multer error:', err);
      return res.status(400).json({ success: false, error: err.message });
    }
    parseCreditNoteHandler(req, res);
  });
};

const parseCreditNoteHandler = async (req, res) => {
  try {
    logger.debug('🔍 Credit note parse request received');
    
    if (!req.file) {
      logger.debug('❌ No file uploaded');
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    logger.debug('📄 File received:', {
      originalname: req.file.originalname,
      filename: req.file.filename,
      size: req.file.size,
      mimetype: req.file.mimetype,
      path: req.file.path,
      public_id: req.file.public_id,
      url: req.file.url
    });

    // Prefer the in-memory buffer — skips the Cloudinary download round-trip
    let fileBuffer = req.file.buffer
      ? (Buffer.isBuffer(req.file.buffer) ? req.file.buffer : Buffer.from(req.file.buffer))
      : null;

    // Download file from Cloudinary for parsing with robust public_id extraction
    if (!fileBuffer) {
    const { downloadFileFromCloudinary } = require('../utils/cloudinary');
    let publicId = req.file.public_id || req.file.filename;
    
    // If still no public_id, try to extract from path
    if (!publicId && req.file.path) {
      // Extract public_id from Cloudinary URL patterns
      const patterns = [
        /\/v\d+\/(.+?)\.pdf$/,  // Standard: /v1234567890/folder/file.pdf
        /\/monginis\/credit-notes\/(.+?)\.pdf$/,  // Custom folder
        /https:\/\/res\.cloudinary\.com\/[^\/]+\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Full URL
        /\/raw\/upload\/v\d+\/(.+?)\.pdf$/,  // Alternative path
        /\/upload\/v\d+\/(.+?)\.pdf$/  // Another alternative
      ];
      
      for (const pattern of patterns) {
        const match = req.file.path.match(pattern);
        if (match) {
          publicId = match[1];
          logger.debug('✅ Extracted public_id using pattern:', pattern.toString(), '->', publicId);
          break;
        }
      }
    }
    
    // Last resort: use original filename without extension
    if (!publicId && req.file.originalname) {
      publicId = req.file.originalname.replace(/\.[^/.]+$/, "");
      logger.debug('Using original filename as public_id:', publicId);
    }
    
    logger.debug('Using public_id:', publicId);
    
    if (!publicId) {
      logger.error('No public_id found. File object:', {
        path: req.file.path,
        public_id: req.file.public_id,
        filename: req.file.filename,
        originalname: req.file.originalname
      });
      return res.status(400).json({ 
        success: false, 
        error: 'Could not determine Cloudinary public_id for file download' 
      });
    }
    
    fileBuffer = await downloadFileFromCloudinary(publicId);
    }

    const parsedData = await parsePdf({ kind: 'creditNote', buffer: fileBuffer, fileName: req.file.originalname });
    const parser = new CreditNoteParser(); // kept for validateParsedData (cheap, no parsing)
    
    logger.debug('📊 Parse result:', {
      success: parsedData.success,
      error: parsedData.error,
      creditNotesCount: parsedData.creditNotes?.length || 0
    });
    
    if (!parsedData.success) {
      logger.debug('❌ Parse failed:', parsedData.error);
      return res.status(400).json({ success: false, error: parsedData.error });
    }

    // Validate parsed data
    const validation = parser.validateParsedData(parsedData);
    logger.debug('✅ Validation result:', validation);
    
    if (!validation.isValid) {
      logger.debug('❌ Validation failed:', validation.errors);
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid credit note format',
        validationErrors: validation.errors
      });
    }

    logger.debug('✅ Credit note parsed successfully, sending response');
    res.json({ 
      success: true, 
      creditNotes: parsedData.creditNotes || [],
      totalCreditNotes: parsedData.totalCreditNotes || parsedData.creditNotes?.length || 0,
      debugInfo: parsedData.debugInfo || { totalLines: 0, firstLines: [] },
      message: 'Credit note parsed successfully'
    });
  } catch (error) {
    logger.error('❌ Error parsing credit note:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Parse and process credit note from file path (for stored files)
const parseCreditNoteFromPath = async (req, res) => {
  try {
    const { filePath, date } = req.body; // Changed from fileName to filePath to match upload response
    
    if (!filePath) {
      return res.status(400).json({ success: false, error: 'File path is required' });
    }

    const fullFilePath = path.join(__dirname, '..', filePath); // Resolve full path from relative path
    if (!fs.existsSync(fullFilePath)) {
      return res.status(404).json({ success: false, error: 'File not found' });
    }

    const parsedData = await parsePdf({ kind: 'creditNote', filePath: fullFilePath });
    const parser = new CreditNoteParser(); // kept for validateParsedData (cheap, no parsing)
    
    if (!parsedData.success) {
      return res.status(400).json({ success: false, error: parsedData.error });
    }

    // Validate parsed data
    const validation = parser.validateParsedData(parsedData);
    if (!validation.isValid) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid credit note format',
        validationErrors: validation.errors
      });
    }

    // Process each credit note
    const processResults = [];
    
    for (const creditNote of parsedData.creditNotes) {
      const targetDate = date || creditNote.date;
      if (!targetDate) {
        processResults.push({
          creditNoteNumber: creditNote.creditNoteNumber,
        success: false, 
          error: 'Date is required'
        });
        continue;
      }

      // Process with returns controller
      const processResult = await returnsController.processCreditNote(req, res, {
        creditNoteData: creditNote.items,
        date: targetDate
      });
      processResults.push({
        creditNoteNumber: creditNote.creditNoteNumber,
        date: targetDate,
        ...processResult
      });
    }

    res.json({ 
      success: true, 
      message: 'Credit note parsed and processed successfully',
      parsedData: {
        totalCreditNotes: parsedData.totalCreditNotes,
        creditNotes: parsedData.creditNotes
      },
      processResults
    });
  } catch (error) {
    logger.error('Error parsing credit note:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Process credit note with returns (internal function)
const processCreditNoteWithReturns = async (req, res, { creditNoteData, date }) => {
  try {
    // Delegate to returnsController with proper context
    const result = await returnsController.processCreditNote(req, res, { creditNoteData, date });
    return result || { success: false, error: 'Processing failed' };
  } catch (error) {
    logger.error('Error processing credit note with returns:', error);
    throw error;
  }
};

// Get credit note processing history
const getCreditNoteHistory = async (req, res) => {
  try {
    const { date } = req.query;
    
    const reqObj = {
      query: { date: date || istToday() }
    };
    
    const resData = await returnsController.getProcessedReturnsForCreditNote(reqObj, res);
    
    if (resData.success) {
      const processedReturns = resData.processedReturns;
      const summary = {
        totalReturns: processedReturns.length,
        pendingReturns: processedReturns.filter(r => r.creditStatus === 'pending').length,
        receivedReturns: processedReturns.filter(r => r.creditStatus === 'received').length,
        grmReturns: processedReturns.filter(r => r.type === 'GRM').length,
        gvnReturns: processedReturns.filter(r => r.type === 'GVN').length
      };
      
      res.json({
        success: true,
        date: resData.date,
        summary,
        returns: processedReturns
      });
    } else {
      res.status(500).json({ success: false, error: 'Failed to fetch returns data' });
    }
  } catch (error) {
    logger.error('Error fetching credit note history:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get missing return dates for a month (all calendar dates without credit notes)
const getMissingReturnDates = async (req, res) => {
  try {
    const { month } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Invalid month format. Use YYYY-MM' 
      });
    }
    
    const [year, monthNum] = month.split('-').map(Number);
    
    // Get all dates in the month that have a GRM (expired goods) credit note -
    // only expired claims satisfy coverage; GVN/OTHERS notes don't count
    let query = `
      SELECT DISTINCT DATE(COALESCE(return_date, date)) as return_date
      FROM credit_notes
      WHERE DATE_FORMAT(COALESCE(return_date, date), '%Y-%m') = ?
      AND UPPER(reason) LIKE '%EXPIRED%'
    `;
    const params = [month];
    
    if (storeId) {
      query += ` AND store_id = ?`;
      params.push(storeId);
    }
    
    query += ` ORDER BY return_date ASC`;
    
    const [creditNoteDates] = await db.execute(query, params);
    
    const creditNoteDateSet = new Set(
      creditNoteDates.map(d => istDateString(d.return_date))
    );
    
    // Generate calendar dates for the month, but only up to today (IST) —
    // future dates are not yet expected to have credit notes
    const todayStr = istToday();
    const missingDates = [];
    const daysInMonth = new Date(year, monthNum, 0).getDate();

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(monthNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (dateStr > todayStr) break;
      if (!creditNoteDateSet.has(dateStr)) {
        missingDates.push(dateStr);
      }
    }
    
    res.json({
      success: true,
      month,
      missingDates,
      count: missingDates.length
    });
  } catch (error) {
    logger.error('Error fetching missing return dates:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Store parsed credit note in database
const storeCreditNote = async (req, res) => {
  try {
    const { creditNoteData, fileName, originalName } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store context required' });
    }
    
    if (!creditNoteData || !creditNoteData.creditNotes) {
      return res.status(400).json({ success: false, error: 'Credit note data is required' });
    }

    const storedCreditNotes = [];
    
    for (const creditNote of creditNoteData.creditNotes) {
      const creditNoteRecord = {
        credit_note_number: creditNote.creditNoteNumber,
        date: creditNote.date,
        receiver_name: creditNote.receiver?.name || '',
        receiver_gstin: creditNote.receiver?.gstin || '',
        reason: creditNote.isDebitNote ? 'DEBIT NOTE' : (creditNote.reason || ''),
        total_items: creditNote.totalItems,
        gross_value: creditNote.totals?.grossValue || 0,
        net_value: creditNote.totals?.netValue || 0,
        file_name: fileName,
        original_name: originalName,
        store_id: storeId,
        items: JSON.stringify(creditNote.items),
        created_at: new Date()
      };

      try {
        const [result] = await db.execute(
          `INSERT INTO credit_notes 
           (credit_note_number, date, receiver_name, receiver_gstin, reason, total_items, gross_value, net_value, file_name, original_name, store_id, items, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            creditNoteRecord.credit_note_number,
            creditNoteRecord.date,
            creditNoteRecord.receiver_name,
            creditNoteRecord.receiver_gstin,
            creditNoteRecord.reason,
            creditNoteRecord.total_items,
            creditNoteRecord.gross_value,
            creditNoteRecord.net_value,
            creditNoteRecord.file_name,
            creditNoteRecord.original_name,
            creditNoteRecord.store_id,
            creditNoteRecord.items,
            creditNoteRecord.created_at
          ]
        );

        storedCreditNotes.push({
          id: result.insertId,
          ...creditNoteRecord,
          items: creditNote.items
        });
      } catch (dbError) {
        if (dbError.code === 'ER_DUP_ENTRY') {
          storedCreditNotes.push({
            creditNoteNumber: creditNoteRecord.credit_note_number,
        success: false, 
            error: 'Duplicate credit note number'
      });
        } else {
          throw dbError;
        }
      }
    }

    salesCache.invalidateStore(storeId);

    res.json({
      success: true,
      message: 'Credit notes stored successfully',
      storedCreditNotes
    });
  } catch (error) {
    logger.error('Error storing credit note:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get all credit notes with month filter - from credit_notes table (original with items/loss)
const getAllCreditNotes = async (req, res) => {
  try {
    const { month, by } = req.query;
    // by=cn_date groups by the credit note's own date; default groups by return date
    const dateExpr = by === 'cn_date' ? 'date' : 'COALESCE(return_date, date)';
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
    // Handle "all" case for full year data
    if (month && (month === 'all' || month.includes('-all'))) {
      let yearToUse;
      if (month.includes('-all')) {
        yearToUse = month.split('-')[0];
      } else {
        yearToUse = istToday().slice(0, 4);
      }
      
      if (!yearToUse || !/^\d{4}$/.test(yearToUse)) {
        return res.status(400).json({ 
          success: false, 
          error: 'Invalid year format' 
        });
      }
      
      // Return demo data if demo user
      
      
      const query = `
        SELECT 
          id,
          credit_note_number,
          date,
          return_date,
          receiver_name,
          receiver_gstin,
          reason,
          total_items,
          gross_value,
          net_value,
          file_name,
          original_name,
          items,
          created_at,
          COALESCE(status, 'pending') as status
        FROM credit_notes
        WHERE YEAR(${dateExpr}) = ?
        ${storeId ? 'AND store_id = ?' : ''}
        ORDER BY date DESC, created_at DESC LIMIT 5000
      `;
      
      const params = [yearToUse];
      if (storeId) params.push(storeId);
      
      const [creditNotes] = await db.execute(query, params);
      
      const validCreditNotes = creditNotes.filter(row => {
        try {
          if (row.items && typeof row.items === 'string') {
            JSON.parse(row.items);
          }
          return true;
        } catch (e) {
          logger.warn(`Skipping credit note ${row.id} due to invalid items JSON`);
          return false;
        }
      });
      
      return res.json({
        success: true,
        creditNotes: validCreditNotes.map(row => ({
          id: row.id,
          creditNoteNumber: row.credit_note_number,
          date: row.date,
          returnDate: row.return_date || row.date,
          receiverName: row.receiver_name,
          receiverGstin: row.receiver_gstin,
          reason: row.reason,
          totalItems: row.total_items,
          grossValue: Number(row.gross_value) || 0,
          netValue: Number(row.net_value) || 0,
          fileName: row.file_name,
          originalName: row.original_name,
          status: row.status || 'pending',
          items: (() => {
            try {
              if (!row.items) return [];
              if (typeof row.items === 'string') {
                return JSON.parse(row.items);
              }
              return row.items;
            } catch (e) {
              logger.warn('Failed to parse items JSON:', e.message);
              return [];
            }
          })(),
          createdAt: row.created_at
        }))
      });
    }
    
    // Return demo data if demo user
    
    
    let query = `
      SELECT 
        id,
        credit_note_number,
        date,
        return_date,
        receiver_name,
        receiver_gstin,
        reason,
        total_items,
        gross_value,
        net_value,
        file_name,
        original_name,
        items,
        created_at,
        COALESCE(status, 'pending') as status
      FROM credit_notes
    `;
    
    const params = [];
    
    if (month) {
      query += ` WHERE DATE_FORMAT(${dateExpr}, '%Y-%m') = ?`;
      params.push(month);
    }
    
    if (storeId) {
      query += month ? ` AND store_id = ?` : ` WHERE store_id = ?`;
      params.push(storeId);
    }
    
    query += ` ORDER BY date DESC, created_at DESC LIMIT 1000`;
    
    const [creditNotes] = await db.execute(query, params);
    
    // Filter out any credit notes with invalid items JSON
    const validCreditNotes = creditNotes.filter(row => {
      try {
        if (row.items && typeof row.items === 'string') {
          JSON.parse(row.items);
        }
        return true;
      } catch (e) {
        logger.warn(`Skipping credit note ${row.id} due to invalid items JSON`);
        return false;
      }
    });
    
    res.json({
      success: true,
      creditNotes: validCreditNotes.map(row => ({
        id: row.id,
        creditNoteNumber: row.credit_note_number,
        date: row.date,
        returnDate: row.return_date || row.date,
        receiverName: row.receiver_name,
        receiverGstin: row.receiver_gstin,
        reason: row.reason,
        totalItems: row.total_items,
        grossValue: Number(row.gross_value) || 0,
        netValue: Number(row.net_value) || 0,
        fileName: row.file_name,
        originalName: row.original_name,
        status: row.status || 'pending',
        items: (() => {
          try {
            if (!row.items) return [];
            if (typeof row.items === 'string') {
              return JSON.parse(row.items);
            }
            return row.items;
          } catch (e) {
            logger.warn('Failed to parse items JSON:', e.message);
            return [];
          }
        })(),
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    logger.error('Error fetching credit notes:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get credit note details by ID
const getCreditNoteDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    
    // Return demo data if demo user
    
    
    const [rows] = await db.execute(
      `SELECT 
        id,
        credit_note_number,
        date,
        return_date,
        receiver_name,
        receiver_gstin,
        reason,
        total_items,
        gross_value,
        net_value,
        file_name,
        original_name,
        items,
        created_at
      FROM credit_notes 
      WHERE id = ?${storeFilter}`,
      [id, ...storeParams]
    );
    
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Credit note not found' });
    }
    
    const creditNote = rows[0];
    
    res.json({
      success: true,
      creditNote: {
        id: creditNote.id,
        creditNoteNumber: creditNote.credit_note_number,
        date: creditNote.date,
        returnDate: creditNote.return_date || creditNote.date, // Use return_date if available, otherwise fallback to date
        receiverName: creditNote.receiver_name,
        receiverGstin: creditNote.receiver_gstin,
        reason: creditNote.reason,
        totalItems: creditNote.total_items,
        grossValue: Number(creditNote.gross_value) || 0,
        netValue: Number(creditNote.net_value) || 0,
        fileName: creditNote.file_name,
        originalName: creditNote.original_name,
        items: (() => {
          try {
            if (!creditNote.items) return [];
            if (typeof creditNote.items === 'string') {
              return JSON.parse(creditNote.items);
            }
            return creditNote.items;
          } catch (e) {
            logger.warn('Failed to parse items JSON in credit note details:', e.message);
            return [];
          }
        })(),
        createdAt: creditNote.created_at
      }
    });
  } catch (error) {
    logger.error('Error fetching credit note details:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Update credit note status
const updateCreditNoteStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const storeId = resolveStoreId(req, req.body?.store_id || req.query.store_id) || req.user?.store_id;

    if (!status || !['pending', 'cleared'].includes(status)) {
      return res.status(400).json({ 
        success: false, 
        error: 'Status must be either "pending" or "cleared"' 
      });
    }

    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const query = `
      UPDATE credit_notes 
      SET status = ? 
      WHERE id = ?${storeFilter}
    `;

    const [result] = await db.execute(query, [status, id, ...(storeId ? [storeId] : [])]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ 
        success: false, 
        error: 'Credit note not found' 
      });
    }

    res.json({ 
      success: true, 
      message: 'Credit note status updated successfully',
      status 
    });
  } catch (error) {
    logger.error('Error updating credit note status:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Check if credit note exists in any ROS receipt and update status to cleared (reverse logic)
const checkAndUpdateCreditNoteStatus = async (creditNoteId, creditNoteNumber, storeId = null) => {
  try {
    logger.debug(`Checking reverse logic for credit note: ${creditNoteNumber}`);
    
    // Check if this credit note number exists in any ROS receipt bills (same store only)
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    const [rosReceipts] = await db.execute(`
      SELECT id, receipt_number, bills 
      FROM ros_receipts 
      WHERE JSON_SEARCH(bills, 'one', ?, NULL, '$[*].bill_number') IS NOT NULL${storeFilter}
    `, [creditNoteNumber, ...storeParams]);
    
    if (rosReceipts.length > 0) {
      logger.debug(`Found ${rosReceipts.length} ROS receipt(s) containing credit note ${creditNoteNumber}`);
      
      // Update credit note status to cleared
      await db.execute(`
        UPDATE credit_notes 
        SET status = 'cleared' 
        WHERE id = ?
      `, [creditNoteId]);
      
      logger.debug(`Updated credit note ${creditNoteNumber} status to 'cleared' due to existing ROS receipt`);
      
      // Record the clearing in ros_receipt_cleared_items for each matching ROS receipt
      for (const rosReceipt of rosReceipts) {
        const bills = typeof rosReceipt.bills === 'string' ? JSON.parse(rosReceipt.bills) : rosReceipt.bills;
        
        // Find the matching bill in this ROS receipt
        const matchingBill = bills.find(bill => bill.bill_number === creditNoteNumber);
        if (matchingBill) {
          await db.execute(`
            INSERT INTO ros_receipt_cleared_items 
            (ros_receipt_id, item_type, item_id, bill_number, amount, store_id) 
            VALUES (?, 'credit_note', ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE amount = VALUES(amount)
          `, [rosReceipt.id, creditNoteId, creditNoteNumber, matchingBill.amount, storeId]);
          
          logger.debug(`Recorded clearing for credit note ${creditNoteNumber} in ROS receipt ${rosReceipt.receipt_number}`);
        }
      }
    } else {
      logger.debug(`No ROS receipt found containing credit note ${creditNoteNumber}`);
    }
  } catch (error) {
    logger.error('Error in reverse logic check:', error);
    // Don't throw error - this is a background process
  }
};

// Get credit notes from ROS receipts that don't exist in credit_notes table
const getCreditNotesFromRosReceipts = async (req, res) => {
  try {
    const { month, year } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeFilter = storeId ? ' AND store_id = ?' : '';
    const storeParams = storeId ? [storeId] : [];
    
    if (!month || !year) {
      return res.status(400).json({ 
        success: false, 
        error: 'Month and year are required' 
      });
    }

    // Get all ROS receipts for the specified month/year
    const [rosReceipts] = await db.execute(`
      SELECT id, receipt_number, receipt_date, bills, created_at
      FROM ros_receipts 
      WHERE MONTH(receipt_date) = ? AND YEAR(receipt_date) = ?${storeFilter}
      ORDER BY receipt_date DESC
    `, [parseInt(month), parseInt(year), ...storeParams]);

    const creditNotesFromRos = [];

    for (const rosReceipt of rosReceipts) {
      const bills = typeof rosReceipt.bills === 'string' ? JSON.parse(rosReceipt.bills) : rosReceipt.bills;
      
      // Filter for CN (Credit Note) bills
      const cnBills = bills.filter(bill => bill.doc_type === 'CN');
      
      for (const bill of cnBills) {
        // Check if this credit note already exists in credit_notes table
        const [existingCreditNote] = await db.execute(
          `SELECT id FROM credit_notes WHERE credit_note_number = ?${storeFilter}`,
          [bill.bill_number, ...storeParams]
        );
        
        // If it doesn't exist, add it to the list
        if (existingCreditNote.length === 0) {
          creditNotesFromRos.push({
            id: `ros_${rosReceipt.id}_${bill.bill_number}`, // Unique ID for frontend
            creditNoteNumber: bill.bill_number,
            date: bill.bill_date,
            returnDate: bill.bill_date,
            receiverName: 'From ROS Receipt',
            receiverGstin: 'Unknown GSTIN',
            reason: 'EXPIRED GOODS',
            totalItems: 1,
            grossValue: Number(bill.amount) || 0,
            netValue: Number(bill.amount) || 0,
            fileName: rosReceipt.receipt_number,
            originalName: rosReceipt.receipt_number,
            items: [],
            createdAt: rosReceipt.created_at,
            status: 'cleared', // ROS receipts are already cleared
            source: 'ros_receipt',
            ros_receipt_id: rosReceipt.id,
            ros_receipt_number: rosReceipt.receipt_number
          });
        }
      }
    }

    res.json({
      success: true,
      creditNotes: creditNotesFromRos,
      count: creditNotesFromRos.length
    });

  } catch (error) {
    logger.error('Error fetching credit notes from ROS receipts:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
};

// Get credit notes from credit_notes table that appear in ROS receipts (AC/EC/CN)
const getCreditNotesInRos = async (req, res) => {
  try {
    const { month } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeParams = storeId ? [storeId] : [];
    
    // First, get all credit note numbers from ROS receipts (AC/EC/CN)
    let rosQuery = `
      SELECT bills
      FROM ros_receipts
    `;
    
    const rosParams = [...storeParams];
    
    // Month filter: supports 'YYYY-MM', 'YYYY-all' (Full Year), bare 'YYYY', 'all'
    let monthCond = null;
    let monthParam = null;
    const mStr = String(month || '');
    const allMatch = mStr.match(/^(\d{4})-all$/);
    if (allMatch || /^\d{4}$/.test(mStr)) {
      monthCond = 'YEAR(receipt_date) = ?';
      monthParam = allMatch ? allMatch[1] : mStr;
    } else if (mStr && mStr !== 'all') {
      monthCond = `DATE_FORMAT(receipt_date, '%Y-%m') = ?`;
      monthParam = mStr;
    }

    const whereParts = [];
    if (storeParams.length) whereParts.push('store_id = ?');
    if (monthCond) whereParts.push(monthCond);
    if (whereParts.length) rosQuery += ` WHERE ${whereParts.join(' AND ')}`;
    if (monthParam) rosParams.push(monthParam);
    
    const [rosReceipts] = await db.execute(rosQuery, rosParams);
    
    // Collect all AC/EC/CN credit note numbers from ROS
    const rosCreditNoteNumbers = new Set();
    for (const receipt of rosReceipts) {
      let bills;
      try {
        bills = typeof receipt.bills === 'string' ? JSON.parse(receipt.bills) : receipt.bills;
      } catch (e) {
        continue;
      }
      
      if (Array.isArray(bills)) {
        const creditNoteBills = bills.filter(bill => 
          bill.doc_type && ['AC', 'EC', 'CN'].includes(bill.doc_type.toUpperCase())
        );
        creditNoteBills.forEach(bill => rosCreditNoteNumbers.add(bill.bill_number));
      }
    }
    
    // Fetch credit notes from credit_notes table
    let query = `
      SELECT 
        id,
        credit_note_number,
        date,
        return_date,
        receiver_name,
        receiver_gstin,
        reason,
        total_items,
        gross_value,
        net_value,
        file_name,
        original_name,
        items,
        created_at,
        COALESCE(status, 'pending') as status
      FROM credit_notes
    `;
    
    const params = [...storeParams];

    // Month filter: supports 'YYYY-MM', 'YYYY-all' (Full Year), bare 'YYYY', 'all'
    const cnMonthStr = String(month || '');
    const cnAllMatch = cnMonthStr.match(/^(\d{4})-all$/);
    const cnIsYear = cnAllMatch || /^\d{4}$/.test(cnMonthStr);
    const cnMonthCond = cnIsYear
      ? 'YEAR(COALESCE(return_date, date)) = ?'
      : (cnMonthStr && cnMonthStr !== 'all'
          ? `DATE_FORMAT(COALESCE(return_date, date), '%Y-%m') = ?`
          : null);
    const cnMonthParam = cnAllMatch ? cnAllMatch[1] : cnMonthStr;

    const cnWhere = [];
    if (storeParams.length) cnWhere.push('store_id = ?');
    if (cnMonthCond) cnWhere.push(cnMonthCond);
    if (cnWhere.length) query += ` WHERE ${cnWhere.join(' AND ')}`;
    if (cnMonthCond) params.push(cnMonthParam);

    query += ` ORDER BY date DESC, created_at DESC LIMIT 5000`;
    
    const [creditNotes] = await db.execute(query, params);
    
    // Filter to only include credit notes that appear in ROS receipts
    const rosCreditNotes = creditNotes.filter(row => 
      rosCreditNoteNumbers.has(row.credit_note_number)
    );
    
    // Filter out any credit notes with invalid items JSON
    const validCreditNotes = rosCreditNotes.filter(row => {
      try {
        if (row.items && typeof row.items === 'string') {
          JSON.parse(row.items);
        }
        return true;
      } catch (e) {
        logger.warn(`Skipping credit note ${row.id} due to invalid items JSON`);
        return false;
      }
    });
    
    res.json({
      success: true,
      creditNotes: validCreditNotes.map(row => ({
        id: row.id,
        creditNoteNumber: row.credit_note_number,
        date: row.date,
        returnDate: row.return_date || row.date,
        receiverName: row.receiver_name,
        receiverGstin: row.receiver_gstin,
        reason: row.reason,
        totalItems: row.total_items,
        grossValue: Number(row.gross_value) || 0,
        netValue: Number(row.net_value) || 0,
        fileName: row.file_name,
        originalName: row.original_name,
        status: 'cleared', // ROS credit notes are cleared
        items: (() => {
          try {
            if (!row.items) return [];
            if (typeof row.items === 'string') {
              return JSON.parse(row.items);
            }
            return row.items;
          } catch (e) {
            logger.warn('Failed to parse items JSON:', e.message);
            return [];
          }
        })(),
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    logger.error('Error fetching credit notes in ROS:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get credit notes NOT in ROS receipts (uploaded via CRDR API)
const getCreditNotesNotInRos = async (req, res) => {
  try {
    const { month } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    const storeParams = storeId ? [storeId] : [];
    
    // First, get all credit note numbers from ROS receipts (AC/EC/CN)
    let rosQuery = `
      SELECT bills
      FROM ros_receipts
    `;
    
    const rosParams = [...storeParams];
    
    // Month filter: supports 'YYYY-MM', 'YYYY-all' (Full Year), bare 'YYYY', 'all'
    let monthCond = null;
    let monthParam = null;
    const mStr = String(month || '');
    const allMatch = mStr.match(/^(\d{4})-all$/);
    if (allMatch || /^\d{4}$/.test(mStr)) {
      monthCond = 'YEAR(receipt_date) = ?';
      monthParam = allMatch ? allMatch[1] : mStr;
    } else if (mStr && mStr !== 'all') {
      monthCond = `DATE_FORMAT(receipt_date, '%Y-%m') = ?`;
      monthParam = mStr;
    }

    const whereParts = [];
    if (storeParams.length) whereParts.push('store_id = ?');
    if (monthCond) whereParts.push(monthCond);
    if (whereParts.length) rosQuery += ` WHERE ${whereParts.join(' AND ')}`;
    if (monthParam) rosParams.push(monthParam);
    
    const [rosReceipts] = await db.execute(rosQuery, rosParams);
    
    // Collect all AC/EC/CN credit note numbers from ROS
    const rosCreditNoteNumbers = new Set();
    for (const receipt of rosReceipts) {
      let bills;
      try {
        bills = typeof receipt.bills === 'string' ? JSON.parse(receipt.bills) : receipt.bills;
      } catch (e) {
        continue;
      }
      
      if (Array.isArray(bills)) {
        const creditNoteBills = bills.filter(bill => 
          bill.doc_type && ['AC', 'EC', 'CN'].includes(bill.doc_type.toUpperCase())
        );
        creditNoteBills.forEach(bill => rosCreditNoteNumbers.add(bill.bill_number));
      }
    }
    
    // Fetch credit notes from credit_notes table
    let query = `
      SELECT 
        id,
        credit_note_number,
        date,
        return_date,
        receiver_name,
        receiver_gstin,
        reason,
        total_items,
        gross_value,
        net_value,
        file_name,
        original_name,
        items,
        created_at,
        COALESCE(status, 'pending') as status
      FROM credit_notes
    `;
    
    const params = [...storeParams];

    // Month filter: supports 'YYYY-MM', 'YYYY-all' (Full Year), bare 'YYYY', 'all'
    const cnMonthStr = String(month || '');
    const cnAllMatch = cnMonthStr.match(/^(\d{4})-all$/);
    const cnIsYear = cnAllMatch || /^\d{4}$/.test(cnMonthStr);
    const cnMonthCond = cnIsYear
      ? 'YEAR(COALESCE(return_date, date)) = ?'
      : (cnMonthStr && cnMonthStr !== 'all'
          ? `DATE_FORMAT(COALESCE(return_date, date), '%Y-%m') = ?`
          : null);
    const cnMonthParam = cnAllMatch ? cnAllMatch[1] : cnMonthStr;

    const cnWhere = [];
    if (storeParams.length) cnWhere.push('store_id = ?');
    if (cnMonthCond) cnWhere.push(cnMonthCond);
    if (cnWhere.length) query += ` WHERE ${cnWhere.join(' AND ')}`;
    if (cnMonthCond) params.push(cnMonthParam);

    query += ` ORDER BY date DESC, created_at DESC LIMIT 5000`;
    
    const [creditNotes] = await db.execute(query, params);
    
    // Filter to only include credit notes NOT in ROS receipts
    const nonRosCreditNotes = creditNotes.filter(row => 
      !rosCreditNoteNumbers.has(row.credit_note_number)
    );
    
    // Filter out any credit notes with invalid items JSON
    const validCreditNotes = nonRosCreditNotes.filter(row => {
      try {
        if (row.items && typeof row.items === 'string') {
          JSON.parse(row.items);
        }
        return true;
      } catch (e) {
        logger.warn(`Skipping credit note ${row.id} due to invalid items JSON`);
        return false;
      }
    });
    
    res.json({
      success: true,
      creditNotes: validCreditNotes.map(row => ({
        id: row.id,
        creditNoteNumber: row.credit_note_number,
        date: row.date,
        returnDate: row.return_date || row.date,
        receiverName: row.receiver_name,
        receiverGstin: row.receiver_gstin,
        reason: row.reason,
        totalItems: row.total_items,
        grossValue: Number(row.gross_value) || 0,
        netValue: Number(row.net_value) || 0,
        fileName: row.file_name,
        originalName: row.original_name,
        status: row.status || 'pending',
        items: (() => {
          try {
            if (!row.items) return [];
            if (typeof row.items === 'string') {
              return JSON.parse(row.items);
            }
            return row.items;
          } catch (e) {
            logger.warn('Failed to parse items JSON:', e.message);
            return [];
          }
        })(),
        createdAt: row.created_at
      }))
    });
  } catch (error) {
    logger.error('Error fetching credit notes not in ROS:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get total return charges (total loss) for a month
const getTotalReturnCharges = async (req, res) => {
  try {
    const { month } = req.query;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    
    if (!month) {
      return res.status(400).json({ success: false, error: 'Month parameter is required' });
    }

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }
    
    // Month filter: supports 'YYYY-MM', 'YYYY-all' (Full Year), bare 'YYYY', 'all'
    const mStr = String(month || '');
    const allMatch = mStr.match(/^(\d{4})-all$/);
    const isYear = allMatch || /^\d{4}$/.test(mStr);
    const dateCond = isYear
      ? 'YEAR(COALESCE(return_date, date)) = ?'
      : (mStr && mStr !== 'all'
          ? `DATE_FORMAT(COALESCE(return_date, date), '%Y-%m') = ?`
          : null);
    const dateParam = allMatch ? allMatch[1] : mStr;

    // Calculate total loss from credit note items - filter by store_id
    let query = `
      SELECT
        id,
        items
      FROM credit_notes
      WHERE store_id = ?
    `;
    const params = [storeId];
    if (dateCond) {
      query += ` AND ${dateCond}`;
      params.push(dateParam);
    }

    const [creditNotes] = await db.execute(query, params);
    
    let totalLoss = 0;
    let creditNoteCount = 0;
    
    for (const row of creditNotes) {
      try {
        const items = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
        if (Array.isArray(items)) {
          const noteLoss = items.reduce((sum, item) => {
            const rtdPercentage = item.rtd || 0;
            return sum + ((item.total * rtdPercentage) / 100);
          }, 0);
          totalLoss += noteLoss;
          creditNoteCount++;
        }
      } catch (e) {
        logger.warn(`Error parsing items for credit note ${row.id}:`, e);
      }
    }
    
    res.json({
      success: true,
      totalLoss,
      creditNoteCount,
      month
    });
  } catch (error) {
    logger.error('Error getting total return charges:', error);
    res.status(500).json({ success: false, error: 'Failed to get total return charges' });
  }
};

// Get MTD/YTD returns comparison across the last 4 years (same-period end = today IST)
const getReturnsYearComparison = async (req, res) => {
  try {
    const { year } = req.params;
    const storeId = resolveStoreId(req, req.query.store_id) || req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store not resolved' });
    }

    const currentYear = year ? parseInt(year) : parseInt(istToday().slice(0, 4));
    if (!/^\d{4}$/.test(String(currentYear))) {
      return res.status(400).json({ success: false, error: 'Invalid year format' });
    }

    const [istY, istM, istD] = istToday().split('-').map(Number);
    const mm = String(istM).padStart(2, '0');
    const dd = String(istD).padStart(2, '0');

    const periodEndFor = (y) => {
      const candidate = `${y}-${mm}-${dd}`;
      const dt = new Date(`${candidate}T00:00:00Z`);
      if (dt.toISOString().slice(0, 10) !== candidate) {
        const lastDay = new Date(Date.UTC(y, istM, 0)).getUTCDate();
        return `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;
      }
      return candidate;
    };

    const years = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3];
    const minYear = years[years.length - 1];

    const [cnRows] = await db.execute(
      `SELECT YEAR(DATE(COALESCE(return_date, date))) AS y,
              DATE_FORMAT(COALESCE(return_date, date), '%Y-%m-%d') AS d,
              items
       FROM credit_notes
       WHERE store_id = ? AND COALESCE(return_date, date) >= ? AND COALESCE(return_date, date) <= ?`,
      [storeId, `${minYear}-01-01`, `${currentYear}-12-31`]
    );

    // Per-year accumulators: { ytd: {qty, loss}, mtd: {qty, loss} }
    const acc = {};
    for (const y of years) acc[y] = {
      ytd: { qty: 0, loss: 0 },
      mtd: { qty: 0, loss: 0 },
    };

    for (const row of cnRows) {
      const y = Number(row.y);
      if (!acc[y]) continue;
      const d = String(row.d).slice(0, 10);
      const end = periodEndFor(y);
      if (d > end) continue;
      const mtdStart = `${y}-${mm}-01`;
      const isMtd = d >= mtdStart;

      let items = row.items;
      if (typeof items === 'string') { try { items = JSON.parse(items); } catch { items = []; } }
      if (!Array.isArray(items)) continue;

      for (const it of items) {
        const qty = Number(it.quantity) || 0;
        const total = Number(it.total ?? it.amount) || 0;
        const rtd = Number(it.rtd) || 0;
        const loss = total * rtd / 100;
        acc[y].ytd.qty += qty;
        acc[y].ytd.loss += loss;
        if (isMtd) {
          acc[y].mtd.qty += qty;
          acc[y].mtd.loss += loss;
        }
      }
    }

    res.json({
      success: true,
      data: {
        currentYear,
        periodEnd: `${mm}-${dd}`,
        years: years.map(y => ({
          year: y,
          ytd: { qty: Math.round(acc[y].ytd.qty * 100) / 100, loss: Math.round(acc[y].ytd.loss * 100) / 100 },
          mtd: { qty: Math.round(acc[y].mtd.qty * 100) / 100, loss: Math.round(acc[y].mtd.loss * 100) / 100 },
        })),
      },
    });
  } catch (error) {
    logger.error('Error in getReturnsYearComparison:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = {
  checkAndUpdateCreditNoteStatus,
  uploadCreditNote,
  parseCreditNote,
  parseCreditNoteFromPath,
  getMissingReturnDates,
  getCreditNoteHistory,
  storeCreditNote,
  getAllCreditNotes,
  getTotalReturnCharges,
  getCreditNoteDetails,
  updateCreditNoteStatus,
  getCreditNotesFromRosReceipts,
  getCreditNotesInRos,
  getCreditNotesNotInRos,
  getReturnsYearComparison
};