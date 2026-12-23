// Bulk Upload Script for 2023 PDFs
// Bypasses Cloudinary for direct local file processing
// Uses parallel processing with concurrency limits for speed

const fs = require('fs').promises;
const path = require('path');
const db = require('../config/database');
const InvoiceParser = require('../utils/invoiceParser');
const CreditNoteParser = require('../utils/creditNoteParser');
const pdf = require('pdf-parse');

// Configuration
const BASE_DIR = path.join(__dirname, '../../newemail/2023new');
const CONCURRENCY_LIMIT = 2;
const YEAR = '2023';

// Progress tracking
let totalFiles = 0;
let processedFiles = 0;
let failedFiles = 0;
let skippedFiles = 0;
const errors = [];

// Detailed stats by type
const stats = {
  Invoices: { total: 0, processed: 0, skipped: 0, failed: 0, errors: [] },
  CRDR: { total: 0, processed: 0, skipped: 0, failed: 0, errors: [] },
  ROSReceipts: { total: 0, processed: 0, skipped: 0, failed: 0, errors: [] }
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function parseInvoicePDF(filePath) {
  try {
    const buffer = await fs.readFile(filePath);
    const pdfData = await pdf(buffer);
    const invoiceParser = new InvoiceParser();
    const parsedData = invoiceParser.parseFromText(pdfData.text);
    
    if (parsedData.success && parsedData.invoices.length > 0) {
      return parsedData.invoices;
    }
    return null;
  } catch (error) {
    console.error(`Error parsing invoice ${filePath}:`, error.message);
    return null;
  }
}

async function parseCreditNotePDF(filePath) {
  try {
    const buffer = await fs.readFile(filePath);
    const pdfData = await pdf(buffer);
    const creditNoteParser = new CreditNoteParser();
    const parsedData = creditNoteParser.parseFromText(pdfData.text);
    
    if (parsedData.success) {
      return parsedData;
    }
    return null;
  } catch (error) {
    console.error(`Error parsing credit note ${filePath}:`, error.message);
    return null;
  }
}

async function insertInvoice(invoiceData, connection) {
  const { invoiceNo, invoiceDate, store, totalAmount, items } = invoiceData;
  
  const [existing] = await connection.execute(
    'SELECT id FROM invoices WHERE invoice_no = ?',
    [invoiceNo]
  );
  
  if (existing.length > 0) {
    return { success: false, reason: 'exists', id: existing[0].id };
  }
  
  const [result] = await connection.execute(
    `INSERT INTO invoices (invoice_no, invoice_date, store, total_amount, file_reference, uploaded_at)
     VALUES (?, ?, ?, ?, ?, NOW())`,
    [invoiceNo, invoiceDate, store, totalAmount, `${invoiceNo}.pdf`]
  );
  
  const invoiceId = result.insertId;
  
  const roundUpToNearest5 = (value) => {
    const remainder = value % 5;
    return remainder === 0 ? value : value + (5 - remainder);
  };
  
  const computeMrp = (invoicePrice) => {
    const increased = invoicePrice * 1.33;
    return roundUpToNearest5(Math.ceil(increased));
  };
  
  const computeGrmLossValue = (invoicePrice) => Number((invoicePrice * 0.15).toFixed(2));
  
  const invDate = new Date(invoiceDate);
  const today = new Date();
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(today.getDate() - 30);
  const isHistorical = invDate < thirtyDaysAgo || invDate.getFullYear() < 2024;
  
  for (const item of items) {
    let [product] = await connection.execute(
      'SELECT id, invoice_price, sale_price, name, shelf_life_days FROM products WHERE item_code = ?',
      [item.itemCode]
    );
    
    let productId;
    
    if (product && product.length > 0) {
      productId = product[0].id;
      
      if (!isHistorical) {
        const newMrp = computeMrp(item.rate);
        const newGrmValue = computeGrmLossValue(item.rate);
        
        await connection.execute(
          'UPDATE products SET name = ?, invoice_price = ?, sale_price = ?, grm_value = ?, updated_at = NOW() WHERE id = ?',
          [item.itemName, item.rate, newMrp, newGrmValue, productId]
        );
      }
    } else {
      const newMrp = computeMrp(item.rate);
      const newGrmValue = computeGrmLossValue(item.rate);
      
      const [insertResult] = await connection.execute(
        'INSERT INTO products (name, item_code, hsn_code, invoice_price, sale_price, grm_value, category, shelf_life_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [item.itemName, item.itemCode, item.hsnCode, item.rate, newMrp, newGrmValue, null, 0]
      );
      productId = insertResult.insertId;
    }
    
    await connection.execute(
      `INSERT INTO invoice_items (invoice_id, sl_no, item_code, item_name, hsn_code, qty, uom, rate, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, item.slNo, item.itemCode, item.itemName, item.hsnCode, item.qty, item.uom, item.rate, item.total]
    );
    
    const [[productRow]] = await connection.execute('SELECT shelf_life_days FROM products WHERE id = ?', [productId]);
    const shelfLifeDays = productRow ? Number(productRow.shelf_life_days ?? 0) : 0;
    let expiryDateStr;
    if (!shelfLifeDays) {
      expiryDateStr = '2099-12-31';
    } else {
      const exp = new Date(invDate);
      exp.setDate(exp.getDate() + shelfLifeDays);
      expiryDateStr = exp.toISOString().split('T')[0];
    }
    
    const batchInvoicePrice = item.rate;
    const batchSalePrice = computeMrp(item.rate);
    
    await connection.execute(
      `INSERT INTO stock_batches (product_id, quantity, expiry_date, invoice_date, invoice_reference, invoice_price, sale_price, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [productId, item.qty, expiryDateStr, invoiceDate, invoiceNo, batchInvoicePrice, batchSalePrice]
    );
  }
  
  return { success: true, id: invoiceId };
}

async function insertCreditNote(creditNoteData, connection) {
  const { cnNumber, date, items, receiverName, receiverGstin, reason, grossValue, netValue } = creditNoteData;
  
  // Validate required fields
  if (!cnNumber) {
    return { success: false, error: 'Missing credit note number' };
  }
  if (!date) {
    return { success: false, error: 'Missing credit note date' };
  }
  if (!items || !Array.isArray(items)) {
    return { success: false, error: 'Missing or invalid items' };
  }
  
  const [existing] = await connection.execute(
    'SELECT id FROM credit_notes WHERE credit_note_number = ?',
    [cnNumber]
  );
  
  if (existing.length > 0) {
    return { success: false, reason: 'exists', id: existing[0].id };
  }
  
  const [result] = await connection.execute(
    `INSERT INTO credit_notes (credit_note_number, date, return_date, receiver_name, receiver_gstin, reason, items, gross_value, net_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      cnNumber, 
      date, 
      date, 
      receiverName ?? null, 
      receiverGstin ?? null, 
      reason ?? null, 
      JSON.stringify(items), 
      grossValue ?? 0, 
      netValue ?? 0
    ]
  );
  
  return { success: true, id: result.insertId };
}

async function processFilesConcurrently(files, processor, type) {
  const results = [];
  const inProgress = new Set();
  let index = 0;
  
  stats[type].total = files.length;
  
  const processNext = async () => {
    while (index < files.length) {
      const currentIndex = index++;
      const file = files[currentIndex];
      
      inProgress.add(currentIndex);
      
      try {
        const result = await processor(file);
        results[currentIndex] = result;
        processedFiles++;
        stats[type].processed++;
        
        if (result.success) {
          console.log(`[${YEAR} ${type}] ✓ ${file.name} (${stats[type].processed}/${stats[type].total})`);
        } else if (result.reason === 'exists') {
          skippedFiles++;
          stats[type].skipped++;
          console.log(`[${YEAR} ${type}] ⊘ ${file.name} - already exists (${stats[type].processed}/${stats[type].total})`);
        } else {
          failedFiles++;
          stats[type].failed++;
          const error = { file: file.name, error: result.error || 'Unknown error', path: file.path };
          errors.push(error);
          stats[type].errors.push(error);
          console.log(`[${YEAR} ${type}] ✗ ${file.name} - failed (${stats[type].processed}/${stats[type].total})`);
        }
      } catch (error) {
        failedFiles++;
        stats[type].failed++;
        const errorEntry = { file: file.name, error: error.message, path: file.path };
        errors.push(errorEntry);
        stats[type].errors.push(errorEntry);
        console.log(`[${YEAR} ${type}] ✗ ${file.name} - error: ${error.message} (${stats[type].processed}/${stats[type].total})`);
        results[currentIndex] = { success: false, error: error.message };
      } finally {
        inProgress.delete(currentIndex);
      }
      
      await sleep(10);
    }
  };
  
  const workers = [];
  for (let i = 0; i < Math.min(CONCURRENCY_LIMIT, files.length); i++) {
    workers.push(processNext());
  }
  
  await Promise.all(workers);
  return results;
}

async function bulkUpload() {
  console.log(`🚀 Starting bulk upload for ${YEAR}...`);
  console.log(`📁 Base directory: ${BASE_DIR}`);
  console.log(`⚙️  Concurrency limit: ${CONCURRENCY_LIMIT}`);
  console.log('');
  
  try {
    const types = ['Invoices', 'CRDR', 'ROSReceipts'];
    const allFiles = [];
    
    for (const type of types) {
      const dirPath = path.join(BASE_DIR, type);
      try {
        const files = await fs.readdir(dirPath);
        const pdfFiles = files.filter(f => f.toLowerCase().endsWith('.pdf'));
        
        for (const file of pdfFiles) {
          allFiles.push({
            path: path.join(dirPath, file),
            name: file,
            year: YEAR,
            type
          });
        }
        
        console.log(`📂 ${YEAR}/${type}: ${pdfFiles.length} PDFs`);
      } catch (error) {
        console.log(`⚠️  ${YEAR}/${type}: Directory not found or empty`);
      }
    }
    
    totalFiles = allFiles.length;
    console.log(`\n📊 Total files to process: ${totalFiles}`);
    console.log('');
    
    if (totalFiles === 0) {
      console.log('No files to process. Exiting.');
      return;
    }
    
    const invoiceFiles = allFiles.filter(f => f.type === 'Invoices');
    const crdrFiles = allFiles.filter(f => f.type === 'CRDR');
    const rosFiles = allFiles.filter(f => f.type === 'ROSReceipts');
    
    console.log(`📄 Invoices: ${invoiceFiles.length}`);
    console.log(`📄 CRDR: ${crdrFiles.length}`);
    console.log(`📄 ROS Receipts: ${rosFiles.length}`);
    console.log('');
    
    if (invoiceFiles.length > 0) {
      console.log('🔄 Processing Invoices...');
      const connection = await db.getConnection();
      
      try {
        await connection.beginTransaction();
        
        const processInvoice = async (file) => {
          const invoices = await parseInvoicePDF(file.path);
          
          if (!invoices || invoices.length === 0) {
            return { success: false, error: 'Failed to parse PDF' };
          }
          
          for (const invoice of invoices) {
            const result = await insertInvoice(invoice, connection);
            if (!result.success && result.reason !== 'exists') {
              return result;
            }
          }
          
          return { success: true };
        };
        
        await processFilesConcurrently(invoiceFiles, processInvoice, 'Invoices');
        
        await connection.commit();
        console.log('✅ Invoices processed successfully');
      } catch (error) {
        await connection.rollback();
        console.error('❌ Error processing invoices:', error);
        throw error;
      } finally {
        connection.release();
      }
    }
    
    if (crdrFiles.length > 0) {
      console.log('\n🔄 Processing Credit Notes...');
      const connection = await db.getConnection();
      
      try {
        await connection.beginTransaction();
        
        const processCreditNote = async (file) => {
          const parsedResult = await parseCreditNotePDF(file.path);
          
          if (!parsedResult) {
            return { success: false, error: 'Failed to parse PDF' };
          }
          
          // Parser returns an array of credit notes
          const creditNotes = Array.isArray(parsedResult) ? parsedResult : [parsedResult];
          
          let successCount = 0;
          let lastError = null;
          
          for (const creditNote of creditNotes) {
            // Map parser output to expected format
            // Handle different receiver structures
            let receiverName = null;
            let receiverGstin = null;
            
            if (typeof creditNote.receiver === 'string') {
              receiverName = creditNote.receiver;
            } else if (creditNote.receiver && typeof creditNote.receiver === 'object') {
              receiverName = creditNote.receiver.name || null;
              receiverGstin = creditNote.receiver.gstin || null;
            }
            
            const mappedData = {
              cnNumber: creditNote.creditNoteNumber,
              date: creditNote.date,
              items: creditNote.items,
              receiverName: receiverName,
              receiverGstin: receiverGstin,
              reason: creditNote.reason || null,
              grossValue: creditNote.totals?.grossValue ?? 0,
              netValue: creditNote.totals?.netValue ?? 0
            };
            
            const result = await insertCreditNote(mappedData, connection);
            if (result.success) {
              successCount++;
            } else if (result.reason !== 'exists') {
              lastError = result.error;
            }
          }
          
          if (successCount > 0) {
            return { success: true };
          } else {
            return { success: false, error: lastError || 'Failed to insert any credit notes' };
          }
        };
        
        await processFilesConcurrently(crdrFiles, processCreditNote, 'CRDR');
        
        await connection.commit();
        console.log('✅ Credit Notes processed successfully');
      } catch (error) {
        await connection.rollback();
        console.error('❌ Error processing credit notes:', error);
        throw error;
      } finally {
        connection.release();
      }
    }
    
    if (rosFiles.length > 0) {
      console.log('\n⚠️  ROS Receipts: Not implemented yet (skipping)');
      skippedFiles += rosFiles.length;
    }
    
    console.log('\n' + '='.repeat(50));
    console.log(`📊 ${YEAR} UPLOAD SUMMARY`);
    console.log('='.repeat(50));
    console.log(`Total files: ${totalFiles}`);
    console.log(`✅ Processed: ${processedFiles}`);
    console.log(`⊘ Skipped (exists): ${skippedFiles}`);
    console.log(`❌ Failed: ${failedFiles}`);
    console.log('');
    
    console.log('--- Detailed Stats by Type ---');
    for (const [type, stat] of Object.entries(stats)) {
      if (stat.total > 0) {
        console.log(`\n📁 ${type}:`);
        console.log(`   Total: ${stat.total}`);
        console.log(`   ✅ Processed: ${stat.processed}`);
        console.log(`   ⊘ Skipped: ${stat.skipped}`);
        console.log(`   ❌ Failed: ${stat.failed}`);
        
        if (stat.errors.length > 0) {
          console.log(`   Errors (${stat.errors.length}):`);
          stat.errors.slice(0, 5).forEach(err => {
            console.log(`     - ${err.file}: ${err.error}`);
          });
          if (stat.errors.length > 5) {
            console.log(`     ... and ${stat.errors.length - 5} more errors`);
          }
        }
      }
    }
    
    if (errors.length > 0) {
      const logPath = path.join(__dirname, `bulk_upload_${YEAR}_errors_${Date.now()}.json`);
      const logData = {
        timestamp: new Date().toISOString(),
        year: YEAR,
        summary: {
          total: totalFiles,
          processed: processedFiles,
          skipped: skippedFiles,
          failed: failedFiles
        },
        byType: stats,
        errors: errors
      };
      
      await fs.writeFile(logPath, JSON.stringify(logData, null, 2));
      console.log(`\n📝 Error log saved to: ${logPath}`);
    }
    
    const successLogPath = path.join(__dirname, `bulk_upload_${YEAR}_success_${Date.now()}.json`);
    const successLogData = {
      timestamp: new Date().toISOString(),
      year: YEAR,
      summary: {
        total: totalFiles,
        processed: processedFiles,
        skipped: skippedFiles,
        failed: failedFiles
      },
      byType: stats
    };
    
    await fs.writeFile(successLogPath, JSON.stringify(successLogData, null, 2));
    console.log(`📝 Success log saved to: ${successLogPath}`);
    
    console.log(`\n✅ ${YEAR} bulk upload completed!`);
    
  } catch (error) {
    console.error('\n❌ Fatal error:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  bulkUpload()
    .then(() => {
      console.log('\n🎉 Script completed successfully');
      process.exit(0);
    })
    .catch((error) => {
      console.error('\n💥 Script failed:', error);
      process.exit(1);
    });
}

module.exports = { bulkUpload };
