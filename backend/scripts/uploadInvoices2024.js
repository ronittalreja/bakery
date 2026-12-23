const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const FormData = require('form-data');
const axios = require('axios');
const pLimit = require('p-limit');

// Configuration
const BASE_URL = 'https://bakery-backend-e92k.onrender.com';
const DOWNLOADS_DIR = path.join(__dirname, '../../newemail');
const ENDPOINT = '/api/invoices/upload';
const AUTH_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6MTYsInVzZXJuYW1lIjoiUjMzMDkiLCJyb2xlIjoic3RhZmYiLCJpc0RlbW8iOmZhbHNlLCJpYXQiOjE3ODUwNzU2MTgsImV4cCI6MTgxNjYxMTYxOH0.KnhlHYCbdce9-hRI25m2KMc_0R9tkoByrcvMH2DARzs';
const YEAR = '2024new';
const CONCURRENCY_LIMIT = 10; // Increased for speed
const MAX_RETRIES = 3;
const REQUEST_DELAY = 100; // Reduced delay
const SKIP_FIRST = 200; // Skip first 200 invoices

// Helper function to make HTTP request with file upload
async function uploadFile(filePath, token, retryCount = 0) {
  const form = new FormData();
  form.append('file', fs.createReadStream(filePath));
  
  try {
    const response = await axios.post(`${BASE_URL}${ENDPOINT}`, form, {
      headers: {
        ...form.getHeaders(),
        'Authorization': `Bearer ${token}`
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 120000 // 120 second timeout
    });
    
    return response.data;
  } catch (error) {
    if (error.response) {
      throw new Error(`HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`);
    } else if (error.request) {
      // Retry on timeout/connection errors
      if (retryCount < MAX_RETRIES) {
        console.log(`  ⚠ Retry ${retryCount + 1}/${MAX_RETRIES}...`);
        await new Promise(resolve => setTimeout(resolve, 2000 * (retryCount + 1))); // Exponential backoff
        return uploadFile(filePath, token, retryCount + 1);
      }
      throw new Error('No response from server - connection timeout or server down');
    } else {
      throw new Error(`Request setup error: ${error.message}`);
    }
  }
}

// Helper function to get all PDF files from a directory recursively
async function getPdfFiles(dirPath) {
  const files = [];
  
  try {
    const entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
    
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      
      if (entry.isDirectory()) {
        // Recursively get files from subdirectories
        const subFiles = await getPdfFiles(fullPath);
        files.push(...subFiles);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
        files.push(fullPath);
      }
    }
  } catch (error) {
    console.warn(`Warning: Could not read directory ${dirPath}: ${error.message}`);
  }
  
  return files;
}

// Helper function to process files with concurrency limit
async function processFilesConcurrently(files, limit, uploadFn) {
  const results = {
    success: 0,
    failed: 0,
    duplicates: 0,
    errors: []
  };
  
  const limiter = pLimit(limit);
  
  const tasks = files.map((filePath, index) => 
    limiter(async () => {
      const fileName = path.basename(filePath);
      console.log(`[${index + 1}/${files.length}] ${fileName}...`);
      
      try {
        await uploadFn(filePath);
        console.log(`  ✓ Success`);
        results.success++;
      } catch (error) {
        if (error.message.includes('already uploaded') || error.message.includes('Duplicate entry') || error.message.includes('already exists')) {
          console.log(`  ⊘ Skipped (duplicate)`);
          results.duplicates++;
        } else {
          console.error(`  ✗ Failed: ${error.message}`);
          results.failed++;
          results.errors.push({ fileName, error: error.message });
        }
      }
      
      // Add delay between requests to avoid overwhelming server
      await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY));
    })
  );
  
  await Promise.all(tasks);
  return results;
}

// Main function
async function main() {
  console.log('=== Invoices Upload Script - 2024 Only (Fast) ===');
  console.log(`Base URL: ${BASE_URL}`);
  console.log(`Directory: ${DOWNLOADS_DIR}`);
  console.log(`Year: ${YEAR}`);
  console.log(`Concurrency: ${CONCURRENCY_LIMIT}`);
  console.log(`Skipping first ${SKIP_FIRST} invoices`);
  
  const results = {
    total: 0,
    success: 0,
    failed: 0,
    duplicates: 0,
    errors: []
  };

  const yearDir = path.join(DOWNLOADS_DIR, YEAR, 'Invoices');
  
  try {
    await fsPromises.access(yearDir);
  } catch {
    console.log(`Directory not found: ${yearDir}`);
    return;
  }
  
  console.log(`\nProcessing year ${YEAR}...`);
  
  let pdfFiles = await getPdfFiles(yearDir);
  console.log(`Found ${pdfFiles.length} invoice files`);
  
  // Skip first 200 invoices
  if (pdfFiles.length > SKIP_FIRST) {
    pdfFiles = pdfFiles.slice(SKIP_FIRST);
    console.log(`Skipping first ${SKIP_FIRST} invoices, processing ${pdfFiles.length} files`);
  } else {
    console.log(`Only ${pdfFiles.length} files found, skipping all`);
    return;
  }
  
  results.total += pdfFiles.length;
  
  if (pdfFiles.length === 0) {
    console.log('No files to process');
    return;
  }
  
  const yearResults = await processFilesConcurrently(
    pdfFiles, 
    CONCURRENCY_LIMIT, 
    (filePath) => uploadFile(filePath, AUTH_TOKEN)
  );
  
  results.success += yearResults.success;
  results.failed += yearResults.failed;
  results.duplicates += yearResults.duplicates;
  results.errors.push(...yearResults.errors.map(e => ({ ...e, year: YEAR })));

  console.log('\n=== SUMMARY ===');
  console.log(`Total: ${results.total}`);
  console.log(`Successfully uploaded: ${results.success}`);
  console.log(`Duplicates (already in DB): ${results.duplicates}`);
  console.log(`Failed: ${results.failed}`);

  if (results.errors.length > 0) {
    const errorLogPath = path.join(__dirname, `invoices_2024_errors_${Date.now()}.json`);
    await fsPromises.writeFile(errorLogPath, JSON.stringify(results.errors, null, 2));
    console.log(`\nErrors saved to: ${errorLogPath}`);
  }
}

main().catch(console.error);
