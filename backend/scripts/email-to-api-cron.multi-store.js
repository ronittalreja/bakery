const Imap = require('imap');
const { simpleParser } = require('mailparser');
const fs = require('fs');
const path = require('path');
const FormData = require('form-data');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

// ---------------------------------------------------------------------------
// Per-store Gmail credentials
//
// Default store (store_id from DEFAULT_STORE_ID, fallback 1):
//   GMAIL_EMAIL, GMAIL_APP_PASSWORD
//
// Additional stores — one pair per store_id:
//   GMAIL_EMAIL_<STORE_ID>, GMAIL_APP_PASSWORD_<STORE_ID>
//   EMAIL_SENDER_<STORE_ID>   (optional — the FROM address to match;
//                              falls back to RECIPIENT_EMAIL for all stores)
//
// The script auto-discovers stores by scanning env for GMAIL_APP_PASSWORD_*
// keys, so adding a store later only needs new env vars — no code change.
// ---------------------------------------------------------------------------

const DEFAULT_SENDER = process.env.RECIPIENT_EMAIL || 'receipt5@mongini.in';
const apiBaseUrl = process.env.API_URL || 'https://bakery-backend-e92k.onrender.com';
const jwtSecret = getJwtSecret();
const processedFolder = 'PROCESSED_EMAILS';
const tempDir = path.join(__dirname, '../temp-emails');

const buildStoreConfigs = () => {
  const stores = [];
  const seen = new Set();

  // Default store credentials
  if (process.env.GMAIL_EMAIL && process.env.GMAIL_APP_PASSWORD) {
    const storeId = parseInt(process.env.DEFAULT_STORE_ID || process.env.EMAIL_STORE_ID || '1', 10);
    seen.add(storeId);
    stores.push({
      storeId,
      imapUser: process.env.GMAIL_EMAIL,
      appPassword: process.env.GMAIL_APP_PASSWORD,
      senderEmail: process.env.EMAIL_SENDER || DEFAULT_SENDER,
    });
  }

  // Per-store credentials: GMAIL_APP_PASSWORD_<STORE_ID>
  for (const key of Object.keys(process.env)) {
    const m = key.match(/^GMAIL_APP_PASSWORD_(\d+)$/);
    if (!m) continue;
    const storeId = parseInt(m[1], 10);
    if (seen.has(storeId)) continue;
    const email = process.env[`GMAIL_EMAIL_${storeId}`];
    if (!email) {
      console.warn(`⚠️  GMAIL_APP_PASSWORD_${storeId} set but GMAIL_EMAIL_${storeId} missing — skipping store ${storeId}`);
      continue;
    }
    seen.add(storeId);
    stores.push({
      storeId,
      imapUser: email,
      appPassword: process.env[key],
      senderEmail: process.env[`EMAIL_SENDER_${storeId}`] || DEFAULT_SENDER,
    });
  }

  return stores;
};

// Ensure temp directory exists
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir, { recursive: true });
}

// Email classification based on subject
function classifyEmail(subject) {
  const upperSubject = subject.toUpperCase();

  if (upperSubject.includes('INVOICE')) {
    return 'invoice';
  } else if (upperSubject.includes('CRDR')) {
    return 'credit-note';
  } else if (upperSubject.includes('ROSRECEIPT')) {
    return 'ros-receipt';
  }

  return null;
}

// Generate JWT token for authentication (scoped to the store being processed)
function generateAuthToken(storeId) {
  const payload = {
    id: 1,
    username: 'email-cron',
    role: 'super_admin',
    store_id: storeId
  };

  return jwt.sign(payload, jwtSecret, { expiresIn: '1h' });
}

// Upload PDF to API on behalf of the store
async function uploadToApi(pdfPath, emailType, storeId) {
  const formData = new FormData();

  let endpoint;
  switch (emailType) {
    case 'invoice':
      endpoint = '/api/invoices/upload';
      formData.append('file', fs.createReadStream(pdfPath));
      break;
    case 'credit-note':
      endpoint = '/api/credit-notes/upload';
      formData.append('file', fs.createReadStream(pdfPath));
      break;
    case 'ros-receipt':
      endpoint = '/api/ros-receipts/upload';
      formData.append('rosReceipt', fs.createReadStream(pdfPath)); // ROS uses different field name
      break;
    default:
      throw new Error(`Unknown email type: ${emailType}`);
  }

  // Admin uploads may target another store via store_id
  formData.append('store_id', String(storeId));

  try {
    const token = generateAuthToken(storeId);
    const headers = formData.getHeaders();
    headers['Authorization'] = `Bearer ${token}`;

    const response = await axios.post(`${apiBaseUrl}${endpoint}`, formData, {
      headers: headers,
      maxBodyLength: Infinity,
      maxContentLength: Infinity
    });

    console.log(`✅ [store ${storeId}] Successfully uploaded ${emailType} to API`);
    return true;
  } catch (error) {
    console.error(`❌ [store ${storeId}] Failed to upload ${emailType} to API:`, error.response?.data || error.message);
    return false;
  }
}

// Process email
async function processEmail(imap, email, storeCfg) {
  try {
    console.log(`\n📧 [store ${storeCfg.storeId}] Processing email: ${email.subject}`);

    // Parse email using the full source
    const parsed = await simpleParser(email.source || email);

    // Check if email is from the correct sender
    if (!parsed.from?.value?.[0]?.address?.toLowerCase().includes(storeCfg.senderEmail.toLowerCase())) {
      console.log(`⏭️  [store ${storeCfg.storeId}] Skipping email from: ${parsed.from?.value?.[0]?.address}`);
      return false;
    }

    // Classify email based on subject
    const emailType = classifyEmail(parsed.subject || email.subject);
    if (!emailType) {
      console.log(`⏭️  [store ${storeCfg.storeId}] Skipping email - no matching type in subject: ${parsed.subject || email.subject}`);
      return false;
    }

    console.log(`📋 [store ${storeCfg.storeId}] Email classified as: ${emailType}`);

    // Find PDF attachment
    const pdfAttachment = parsed.attachments?.find(att =>
      att.contentType === 'application/pdf' || att.filename?.toLowerCase().endsWith('.pdf')
    );

    if (!pdfAttachment) {
      console.log(`⏭️  [store ${storeCfg.storeId}] No PDF attachment found in email`);
      return false;
    }

    console.log(`📎 [store ${storeCfg.storeId}] Found PDF attachment: ${pdfAttachment.filename}`);

    // Save PDF to temp file
    const tempFilePath = path.join(tempDir, `${Date.now()}_${pdfAttachment.filename}`);
    fs.writeFileSync(tempFilePath, pdfAttachment.content);

    console.log(`💾 Saved PDF to: ${tempFilePath}`);

    // Upload to API
    const uploadSuccess = await uploadToApi(tempFilePath, emailType, storeCfg.storeId);

    // Clean up temp file
    fs.unlinkSync(tempFilePath);
    console.log(`🗑️  Cleaned up temp file`);

    if (uploadSuccess) {
      // Mark email as seen to prevent reprocessing
      imap.addFlags(email.uid, ['\\Seen'], (err) => {
        if (err) {
          console.error(`⚠️  [store ${storeCfg.storeId}] Could not mark email as seen:`, err.message);
        } else {
          console.log(`✅ [store ${storeCfg.storeId}] Marked email as seen`);
        }
      });

      // Move email to processed folder (async, don't wait for it)
      imap.move(email.uid, processedFolder, (err) => {
        if (err) {
          console.error(`⚠️  [store ${storeCfg.storeId}] Could not move email to processed folder:`, err.message);
        } else {
          console.log(`📁 [store ${storeCfg.storeId}] Moved email to ${processedFolder} folder`);
        }
      });

      return true;
    }

    return false;

  } catch (error) {
    console.error(`❌ [store ${storeCfg.storeId}] Error processing email:`, error.message);
    return false;
  }
}

// Fetch and process emails for one store's mailbox
async function fetchAndProcessEmails(storeCfg) {
  console.log(`\n🚀 [store ${storeCfg.storeId}] Starting email fetch at ${new Date().toISOString()}`);

  return new Promise((resolve, reject) => {
    const imap = new Imap({
      user: storeCfg.imapUser,
      password: storeCfg.appPassword,
      host: 'imap.gmail.com',
      port: 993,
      tls: true,
      connTimeout: 10000, // 10 seconds connection timeout
      authTimeout: 5000,   // 5 seconds auth timeout
      tlsOptions: {
        rejectUnauthorized: false // Accept self-signed certificates
      }
    });

    imap.once('ready', () => {
      console.log(`✅ [store ${storeCfg.storeId}] Connected to Gmail IMAP (${storeCfg.imapUser})`);

      // Open INBOX
      imap.openBox('INBOX', false, (err, box) => {
        if (err) {
          console.error(`❌ [store ${storeCfg.storeId}] Error opening INBOX:`, err);
          imap.end();
          reject(err);
          return;
        }

        console.log(`📬 [store ${storeCfg.storeId}] INBOX opened. Total messages: ${box.messages.total}`);

        // Create processed folder if it doesn't exist
        imap.getBoxes((err, boxes) => {
          if (err) {
            console.error(`❌ [store ${storeCfg.storeId}] Error getting mailbox list:`, err);
          } else if (!boxes[processedFolder]) {
            imap.addBox(processedFolder, (err) => {
              if (err) {
                console.error(`⚠️  [store ${storeCfg.storeId}] Could not create ${processedFolder} folder:`, err.message);
              } else {
                console.log(`✅ [store ${storeCfg.storeId}] Created ${processedFolder} folder`);
              }
            });
          }
        });

        // Search for unread emails from the store's sender address
        const searchCriteria = [
          ['UNSEEN'],
          ['FROM', storeCfg.senderEmail]
        ];

        imap.search(searchCriteria, (err, results) => {
          if (err) {
            console.error(`❌ [store ${storeCfg.storeId}] Error searching emails:`, err);
            imap.end();
            reject(err);
            return;
          }

          if (results.length === 0) {
            console.log(`✅ [store ${storeCfg.storeId}] No new emails to process`);
            imap.end();
            resolve(0);
            return;
          }

          console.log(`📨 [store ${storeCfg.storeId}] Found ${results.length} new emails to process`);

          // Fetch emails with full body
          const fetch = imap.fetch(results, {
            bodies: '',
            markSeen: false
          });

          let processedCount = 0;
          let processedPromises = [];

          fetch.on('message', (msg, seqno) => {
            let buffer = '';
            msg.on('body', (stream) => {
              stream.on('data', (chunk) => {
                buffer += chunk.toString('utf8');
              });
            });

            msg.once('end', async () => {
              const email = Imap.parseHeader(buffer);
              email.uid = results[seqno - 1];
              email.source = buffer; // Store full email source for parsing

              const promise = processEmail(imap, email, storeCfg).then(success => {
                if (success) processedCount++;
              });
              processedPromises.push(promise);
            });
          });

          fetch.once('error', (err) => {
            console.error(`❌ [store ${storeCfg.storeId}] Fetch error:`, err);
            imap.end();
            reject(err);
          });

          fetch.once('end', async () => {
            await Promise.all(processedPromises);
            console.log(`\n📊 [store ${storeCfg.storeId}] Processing complete. Successfully processed: ${processedCount}/${results.length} emails`);
            imap.end();
            resolve(processedCount);
          });
        });
      });
    });

    imap.once('error', (err) => {
      console.error(`❌ [store ${storeCfg.storeId}] IMAP error:`, err);
      reject(err);
    });

    imap.once('end', () => {
      console.log(`👋 [store ${storeCfg.storeId}] IMAP connection ended`);
    });

    imap.connect();
  });
}

// Run the email processor across all configured store mailboxes
async function main() {
  const stores = buildStoreConfigs();

  console.log('🚀 Email-to-API processor started!');
  console.log(`� API Base URL: ${apiBaseUrl}`);

  if (!stores.length) {
    console.error('❌ No Gmail credentials configured. Set GMAIL_EMAIL + GMAIL_APP_PASSWORD (default store) and/or GMAIL_EMAIL_<STORE_ID> + GMAIL_APP_PASSWORD_<STORE_ID>.');
    process.exit(1);
  }

  console.log(`� Monitoring ${stores.length} mailbox(es): store ids ${stores.map(s => s.storeId).join(', ')}`);

  let totalProcessed = 0;
  let hadFailure = false;

  // Process each store mailbox independently — one bad mailbox must not
  // stop the others.
  for (const storeCfg of stores) {
    try {
      totalProcessed += await fetchAndProcessEmails(storeCfg);
    } catch (error) {
      hadFailure = true;
      console.error(`❌ [store ${storeCfg.storeId}] Email processing failed:`, error.message || error);
    }
  }

  console.log(`✅ Run complete. Total emails processed: ${totalProcessed}`);
  process.exit(hadFailure ? 1 : 0);
}

main();
