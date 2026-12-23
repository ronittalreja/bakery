// Bulk Upload Script for newemail PDFs
// Bypasses Cloudinary for direct local file processing
// Uses parallel processing with concurrency limits for speed

const fs = require('fs').promises;
const path = require('path');
const db = require('../config/database');
const InvoiceParser = require('../utils/invoiceParser');
const CreditNoteParser = require('../utils/creditNoteParser');
const pdf = require('pdf-parse');

// Configuration
const BASE_DIR = path.join(__dirname, '../../newemail');
const CONCURRENCY_LIMIT = 10; // Process 10 files at a time
const BATCH_SIZE = 50; // Insert in batches of 50
const TARGET_YEAR = process.argv[2] || null; // Optional year parameter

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

// Helper: Sleep function for rate limiting
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Helper: Parse invoice PDF directly from file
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

// Helper: Parse credit note PDF directly from file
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

// Helper: Check if invoice already exists
async function invoiceExists(invoiceNo) {
  const [rows] = await db.execute('SELECT id FROM invoices WHERE invoice_no = ?', [invoiceNo]);
  return rows.length > 0;
}

// Helper: Check if credit note already exists
async function creditNoteExists(cnNumber) {
  const [rows] = await db.execute('SELECT id FROM credit_notes WHERE credit_note_number = ?', [cnNumber]);
  return rows.length > 0;
}

// Helper: Insert invoice directly (bypassing Cloudinary)
async function insertInvoice(invoiceData, connection) {
  const { invoiceNo, invoiceDate, store, totalAmount, items } = invoiceData;
  
  // Check if already exists
  const [existing] = await connection.execute(
    'SELECT id FROM invoices WHERE invoice_no = ?',
    [invoiceNo]
  );
  
  if (existing.length > 0) {
    return { success: false, reason: 'exists', id: existing[0].id };
  }
  
  // Insert invoice
  const [result] = await connection.execute(
    `INSERT INTO invoices (invoice_no, invoice_date, store, total_amount, file_reference, uploaded_at)
     VALUES (?, ?, ?, ?, ?, NOW())`,
    [invoiceNo, invoiceDate, store, totalAmount, `${invoiceNo}.pdf`]
  );
  
  const invoiceId = result.insertId;
  
  // Pricing helpers
  const roundUpToNearest5 = (value) => {
    const remainder = value % 5;
    return remainder === 0 ? value : value + (5 - remainder);
  };
  
  const computeMrp = (invoicePrice) => {
    const increased = invoicePrice * 1.33;
    return roundUpToNearest5(Math.ceil(increased));
  };
  
  const computeGrmLossValue = (invoicePrice) => Number((invoicePrice * 0.15).toFixed(2));
  
  // Determine if historical
  const invDate = new Date(invoiceDate);
  const today = new Date();
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(today.getDate() - 30);
  const isHistorical = invDate < thirtyDaysAgo || invDate.getFullYear() < 2024;
  
  // Process items
  for (const item of items) {
    let [product] = await connection.execute(
      'SELECT id, invoice_price, sale_price, name, shelf_life_days FROM products WHERE item_code = ?',
      [item.itemCode]
    );
    
    let productId;
    
    if (product && product.length > 0) {
      productId = product[0].id;
      
      if (!isHistorical) {
        const inferred = { category: null, shelf_life_days: product[0].shelf_life_days };
        const newMrp = computeMrp(item.rate);
        const newGrmValue = computeGrmLossValue(item.rate);
        
        await connection.execute(
          'UPDATE products SET name = ?, invoice_price = ?, sale_price = ?, grm_value = ?, updated_at = NOW() WHERE id = ?',
          [item.itemName, item.rate, newMrp, newGrmValue, productId]
        );
      }
    } else {
      const inferred = { category: null, shelf_life_days: 0 };
      const newMrp = computeMrp(item.rate);
      const newGrmValue = computeGrmLossValue(item.rate);
      
      const [insertResult] = await connection.execute(
        'INSERT INTO products (name, item_code, hsn_code, invoice_price, sale_price, grm_value, category, shelf_life_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [item.itemName, item.itemCode, item.hsnCode, item.rate, newMrp, newGrmValue, inferred.category, inferred.shelf_life_days]
      );
      productId = insertResult.insertId;
    }
    
    // Insert invoice item
    await connection.execute(
      `INSERT INTO invoice_items (invoice_id, sl_no, item_code, item_name, hsn_code, qty, uom, rate, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, item.slNo, item.itemCode, item.itemName, item.hsnCode, item.qty, item.uom, item.rate, item.total]
    );
    
    // Insert stock batch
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

// Helper: Insert credit note directly
async function insertCreditNote(creditNoteData, connection) {
  const { cnNumber, date, items, receiverName, receiverGstin, reason, grossValue, netValue } = creditNoteData;
  
  // Check if already exists
  const [existing] = await connection.execute(
    'SELECT id FROM credit_notes WHERE credit_note_number = ?',
    [cnNumber]
  );
  
  if (existing.length > 0) {
    return { success: false, reason: 'exists', id: existing[0].id };
  }
  
  // Insert credit note
  const [result] = await connection.execute(
    `INSERT INTO credit_notes (credit_note_number, date, return_date, receiver_name, receiver_gstin, reason, items, gross_value, net_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [cnNumber, date, date, receiverName || null, receiverGstin || null, reason || null, JSON.stringify(items), grossValue || 0, netValue || 0]
  );
  
  return { success: true, id: result.insertId };
}

// Process files with concurrency limit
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
          console.log(`[${type}] ✓ ${file.name} (${stats[type].processed}/${stats[type].total})`);
        } else if (result.reason === 'exists') {
          skippedFiles++;
          stats[type].skipped++;
          console.log(`[${type}] ⊘ ${file.name} - already exists (${stats[type].processed}/${stats[type].total})`);
        } else {
          failedFiles++;
          stats[type].failed++;
          const error = { file: file.name, error: result.error || 'Unknown error', path: file.path };
          errors.push(error);
          stats[type].errors.push(error);
          console.log(`[${type}] ✗ ${file.name} - failed (${stats[type].processed}/${stats[type].total})`);
        }
      } catch (error) {
        failedFiles++;
        stats[type].failed++;
        const errorEntry = { file: file.name, error: error.message, path: file.path };
        errors.push(errorEntry);
        stats[type].errors.push(errorEntry);
        console.log(`[${type}] ✗ ${file.name} - error: ${error.message} (${stats[type].processed}/${stats[type].total})`);
        results[currentIndex] = { success: false, error: error.message };
      } finally {
        inProgress.delete(currentIndex);
      }
      
      // Small delay to prevent overwhelming the database
      await sleep(10);
    }
  };
  
  // Start initial batch of workers
  const workers = [];
  for (let i = 0; i < Math.min(CONCURRENCY_LIMIT, files.length); i++) {
    workers.push(processNext());
  }
  
  await Promise.all(workers);
  return results;
}

// Main function
async function bulkUpload() {
  console.log('🚀 Starting bulk upload from newemail folder...');
  console.log(`📁 Base directory: ${BASE_DIR}`);
  console.log(`⚙️  Concurrency limit: ${CONCURRENCY_LIMIT}`);
  console.log('');
  
  try {
    // Scan all directories
    const years = ['2023new', '2024new', '2025new'];
    const types = ['Invoices', 'CRDR', 'ROSReceipts'];
    
    // Filter by target year if specified
    const yearsToProcess = TARGET_YEAR ? years.filter(y => y.includes(TARGET_YEAR)) : years;
    
    if (yearsToProcess.length === 0) {
      console.log(`❌ No year found matching: ${TARGET_YEAR}`);
      console.log(`Available years: ${years.join(', ')}`);
      return;
    }
    
    const allFiles = [];
    
    for (const year of yearsToProcess) {
      for (const type of types) {
        const dirPath = path.join(BASE_DIR, year, type);
        try {
          const files = await fs.readdir(dirPath);
          const pdfFiles = files.filter(f => f.toLowerCase().endsWith('.pdf'));
          
          for (const file of pdfFiles) {
            allFiles.push({
              path: path.join(dirPath, file),
              name: file,
              year,
              type
            });
          }
          
          console.log(`📂 ${year}/${type}: ${pdfFiles.length} PDFs`);
        } catch (error) {
          console.log(`⚠️  ${year}/${type}: Directory not found or empty`);
        }
      }
    }
    
    totalFiles = allFiles.length;
    console.log(`\n📊 Total files to process: ${totalFiles}`);
    console.log('');
    
    if (totalFiles === 0) {
      console.log('No files to process. Exiting.');
      return;
    }
    
    // Separate by type
    const invoiceFiles = allFiles.filter(f => f.type === 'Invoices');
    const crdrFiles = allFiles.filter(f => f.type === 'CRDR');
    const rosFiles = allFiles.filter(f => f.type === 'ROSReceipts');
    
    console.log(`📄 Invoices: ${invoiceFiles.length}`);
    console.log(`📄 CRDR: ${crdrFiles.length}`);
    console.log(`📄 ROS Receipts: ${rosFiles.length}`);
    console.log('');
    
    // Process Invoices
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
          
          // Process all invoices in the PDF
          for (const invoice of invoices) {
            const result = await insertInvoice(invoice, connection);
            if (!result.success && result.reason !== 'exists') {
              return result;
            }
          }
          
          return { success: true };
        };
        
        await processFilesConcurrently(invoiceFiles, processInvoice, 'INV');
        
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
    
    // Process CRDR
    if (crdrFiles.length > 0) {
      console.log('\n🔄 Processing Credit Notes...');
      const connection = await db.getConnection();
      
      try {
        await connection.beginTransaction();
        
        const processCreditNote = async (file) => {
          const creditNote = await parseCreditNotePDF(file.path);
          
          if (!creditNote) {
            return { success: false, error: 'Failed to parse PDF' };
          }
          
          return await insertCreditNote(creditNote, connection);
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
    
    // Process ROS Receipts (placeholder - implement ROS parser if needed)
    if (rosFiles.length > 0) {
      console.log('\n⚠️  ROS Receipts: Not implemented yet (skipping)');
      skippedFiles += rosFiles.length;
    }
    
    // Summary
    console.log('\n' + '='.repeat(50));
    console.log('📊 UPLOAD SUMMARY');
    console.log('='.repeat(50));
    console.log(`Total files: ${totalFiles}`);
    console.log(`✅ Processed: ${processedFiles}`);
    console.log(`⊘ Skipped (exists): ${skippedFiles}`);
    console.log(`❌ Failed: ${failedFiles}`);
    console.log('');
    
    // Detailed stats by type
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
    
    // Save error logs to file
    if (errors.length > 0) {
      const logPath = path.join(__dirname, `bulk_upload_errors_${Date.now()}.json`);
      const logData = {
        timestamp: new Date().toISOString(),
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
    
    // Save success log
    const successLogPath = path.join(__dirname, `bulk_upload_success_${Date.now()}.json`);
    const successLogData = {
      timestamp: new Date().toISOString(),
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
    
    console.log('\n✅ Bulk upload completed!');
    
  } catch (error) {
    console.error('\n❌ Fatal error:', error);
    process.exit(1);
  }
}

// Run the script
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
