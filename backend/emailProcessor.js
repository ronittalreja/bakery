const logger = require('./utils/logger').createLogger('emailProcessor');
const Imap = require('imap');
const { simpleParser } = require('mailparser');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./utils/jwtSecret');
const { getDefaultStoreId } = require('./utils/defaultStore');
require('dotenv').config();

class EmailProcessor {
  constructor() {
    this.imapConfig = {
      user: process.env.GMAIL_EMAIL,
      password: process.env.GMAIL_APP_PASSWORD,
      host: 'imap.gmail.com',
      port: 993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      connTimeout: 60000, // 60 seconds connection timeout
      authTimeout: 60000 // 60 seconds authentication timeout
    };
    
    this.processedEmailsFile = path.join(__dirname, 'processed_emails.json');
    this.processedEmails = this.loadProcessedEmails();
    this.backendUrl = process.env.BACKEND_URL || 'http://localhost:5000';
  }

  loadProcessedEmails() {
    try {
      if (fs.existsSync(this.processedEmailsFile)) {
        const data = fs.readFileSync(this.processedEmailsFile, 'utf8');
        return JSON.parse(data);
      }
    } catch (error) {
      logger.info('No processed emails file found, starting fresh');
    }
    return {};
  }

  saveProcessedEmails() {
    try {
      fs.writeFileSync(this.processedEmailsFile, JSON.stringify(this.processedEmails, null, 2));
    } catch (error) {
      logger.error('Error saving processed emails:', error);
    }
  }

  isEmailProcessed(messageId) {
    return this.processedEmails[messageId] !== undefined;
  }

  markEmailAsProcessed(messageId, type, status) {
    this.processedEmails[messageId] = {
      type,
      status,
      processedAt: new Date().toISOString()
    };
    this.saveProcessedEmails();
  }

  async generateAuthToken() {
    const payload = {
      id: 1,
      username: 'admin',
      role: 'admin',
      store_id: await getDefaultStoreId()
    };
    return jwt.sign(payload, getJwtSecret(), { expiresIn: '1h' });
  }

  detectEmailType(subject) {
    const subjectLower = subject.toLowerCase();
    
    if (subjectLower.includes('invoice')) {
      return 'invoice';
    } else if (subjectLower.includes('crdr') || subjectLower.includes('credit') || subjectLower.includes('debit')) {
      return 'crdr';
    } else if (subjectLower.includes('rosreceipt') || subjectLower.includes('ros receipt')) {
      return 'rosreceipt';
    }
    
    return 'unknown';
  }

  detectStoreId(subject) {
    // Try to extract store code from subject (e.g., R3309, R3399)
    const storeMatch = subject.match(/R\d{4}/i);
    if (storeMatch) {
      const storeCode = storeMatch[0].toUpperCase();
      logger.info(`🏪 Detected store code from subject: ${storeCode}`);
      // You may need to map store codes to store IDs here
      // For now, return null and let the backend handle it with default
      return null;
    }
    return null;
  }

  async uploadToBackend(emailData, attachments) {
    try {
      const formData = new FormData();
      
      // Add email metadata
      formData.append('subject', emailData.subject);
      formData.append('from', emailData.from);
      formData.append('date', emailData.date);
      formData.append('messageId', emailData.messageId);
      
      // Detect and add store_id from subject if possible
      const detectedStoreId = this.detectStoreId(emailData.subject);
      if (detectedStoreId) {
        formData.append('store_id', detectedStoreId.toString());
        logger.info(`🏪 Adding store_id to upload: ${detectedStoreId}`);
      }
      
      // Add attachments if any
      if (attachments && attachments.length > 0) {
        attachments.forEach((attachment, index) => {
          // Use different field names based on email type
          const fieldName = emailData.type === 'rosreceipt' ? 'rosReceipt' : 'file';
          formData.append(fieldName, attachment.content, {
            filename: attachment.filename,
            contentType: attachment.contentType
          });
        });
      }

      let endpoint;
      switch (emailData.type) {
        case 'invoice':
          endpoint = '/api/invoices/upload';
          break;
        case 'crdr':
          endpoint = '/api/credit-notes/upload';
          break;
        case 'rosreceipt':
          endpoint = '/api/ros-receipts/upload';
          break;
        default:
          throw new Error(`Unknown email type: ${emailData.type}`);
      }

      const token = await this.generateAuthToken();
      logger.info(`🔑 Generated auth token for default store`);

      const response = await axios.post(`${this.backendUrl}${endpoint}`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
          'Authorization': `Bearer ${token}`
        },
        timeout: 30000
      });

      logger.info(`✅ Successfully uploaded ${emailData.type} email: ${emailData.subject}`);
      logger.info(`📊 Response data:`, response.data);
      return response.data;

    } catch (error) {
      logger.error(`❌ Failed to upload ${emailData.type} email:`, error.response?.data?.error || error.message);
      logger.error(`❌ Full error details:`, error.response?.data);
      throw error;
    }
  }

  async processEmail(buffer, seqno) {
    let parsed = null;
    let messageId = null;
    let emailType = null;
    
    try {
      parsed = await simpleParser(buffer);
      messageId = parsed.messageId;
      
      // Skip if already processed
      if (this.isEmailProcessed(messageId)) {
        logger.info(`⏭️  Skipping already processed email: ${parsed.subject}`);
        return;
      }

      // Only process emails from receipt5@mongini.in
      if (!parsed.from.text.includes('receipt5@mongini.in')) {
        return;
      }

      emailType = this.detectEmailType(parsed.subject);
      
      if (emailType === 'unknown') {
        logger.info(`❓ Unknown email type, skipping: ${parsed.subject}`);
        this.markEmailAsProcessed(messageId, 'unknown', 'skipped');
        return;
      }

      logger.info(`📧 Processing ${emailType.toUpperCase()} email: ${parsed.subject}`);

      // Prepare email data
      const emailData = {
        messageId,
        subject: parsed.subject,
        from: parsed.from.text,
        date: parsed.date?.toISOString(),
        type: emailType,
        text: parsed.text,
        html: parsed.html
      };

      // Extract attachments
      const attachments = [];
      if (parsed.attachments && parsed.attachments.length > 0) {
        for (const attachment of parsed.attachments) {
          if (attachment.contentType === 'application/pdf' || 
              attachment.contentType.includes('image')) {
            // Handle different attachment content formats
            let content;
            if (Buffer.isBuffer(attachment.content)) {
              content = attachment.content;
            } else if (attachment.content instanceof Uint8Array) {
              content = Buffer.from(attachment.content);
            } else if (typeof attachment.content === 'string') {
              content = Buffer.from(attachment.content, 'base64');
            } else {
              content = Buffer.from(attachment.content);
            }
            
            attachments.push({
              filename: attachment.filename,
              content: content,
              contentType: attachment.contentType
            });
          }
        }
      }

      // Upload to backend
      await this.uploadToBackend(emailData, attachments);
      
      // Mark as processed locally
      this.markEmailAsProcessed(messageId, emailType, 'success');

    } catch (error) {
      logger.error(`❌ Error processing email:`, error.message);
      // Mark as processed even on failure to prevent duplicate attempts
      if (messageId) {
        this.markEmailAsProcessed(messageId, 'error', error.message);
      }
    }
  }

  async fetchEmails() {
    return new Promise((resolve, reject) => {
      const imap = new Imap(this.imapConfig);
      let timeoutId;

      imap.once('ready', () => {
        logger.info('🔗 Connected to Gmail');
        
        imap.openBox('INBOX', false, (err, box) => {
          if (err) {
            clearTimeout(timeoutId);
            reject(err);
            return;
          }

          logger.info(`📬 Total messages in INBOX: ${box.messages.total}`);

          // Get yesterday's date in the format IMAP expects (DD-MMM-YYYY)
          const yesterday = new Date();
          yesterday.setDate(yesterday.getDate() - 1);
          const yesterdayStr = yesterday.toLocaleDateString('en-US', { 
            day: '2-digit', 
            month: 'short', 
            year: 'numeric',
            timeZone: 'Asia/Kolkata'
          }).replace(',', '');

          logger.info(`📅 Searching for emails from: ${yesterdayStr}`);

          // Search for emails from yesterday onwards
          // We rely on local processed_emails.json for deduplication
          imap.search(
            [['FROM', 'receipt5@mongini.in'], ['SINCE', yesterdayStr]],
            (err, results) => {
            if (err) {
              clearTimeout(timeoutId);
              logger.error('Search error:', err);
              imap.end();
              reject(err);
              return;
            }

            if (!results || results.length === 0) {
              logger.info('📭 No new emails from receipt5@mongini.in from yesterday onwards');
              clearTimeout(timeoutId);
              imap.end();
              resolve();
              return;
            }

            logger.info(`📨 Found ${results.length} new emails from receipt5@mongini.in from yesterday onwards`);

            // Process emails sequentially to avoid overwhelming the system
            const fetch = imap.fetch(results, { bodies: '', struct: true });
            let processedCount = 0;
            let errorCount = 0;
            
            fetch.on('message', (msg, seqno) => {
              let buffer = '';
              
              msg.on('body', (stream, info) => {
                stream.on('data', (chunk) => {
                  buffer += chunk.toString('utf8');
                });
                
                stream.once('end', async () => {
                  try {
                    await this.processEmail(buffer, seqno);
                    processedCount++;
                    logger.info(`✅ Processed ${processedCount}/${results.length} emails`);
                  } catch (error) {
                    errorCount++;
                    logger.error(`❌ Error processing email ${processedCount + errorCount}:`, error.message);
                  }
                });
              });
            });

            fetch.once('error', (err) => {
              clearTimeout(timeoutId);
              logger.error('Fetch error:', err);
              imap.end();
              reject(err);
            });

            fetch.once('end', () => {
              logger.info(`✅ Done fetching all messages. Success: ${processedCount}, Errors: ${errorCount}`);
              clearTimeout(timeoutId);
              imap.end();
              resolve();
            });
          });
        });
      });

      imap.once('error', (err) => {
        clearTimeout(timeoutId);
        logger.error('IMAP error:', err);
        reject(err);
      });

      imap.once('end', () => {
        clearTimeout(timeoutId);
        logger.info('🔌 Connection ended');
      });

      // Add timeout to prevent infinite loops
      timeoutId = setTimeout(() => {
        logger.info('⏱️ Timeout reached, forcing connection close');
        imap.end();
        resolve();
      }, 300000); // 5 minutes max

      imap.connect();
    });
  }

  async start() {
    logger.info('🚀 Starting email processor...');
    logger.info(`📧 Monitoring: ${this.imapConfig.user}`);
    logger.info(`🎯 Target sender: receipt5@mongini.in`);
    logger.info(`🔄 Upload URL: ${this.backendUrl}`);
    
    try {
      await this.fetchEmails();
      logger.info('✅ Email processing completed');
    } catch (error) {
      logger.error('❌ Email processing failed:', error);
      throw error;
    }
  }
}

// Run the processor
if (require.main === module) {
  const processor = new EmailProcessor();
  processor.start().catch(console.error);
}

module.exports = EmailProcessor;
