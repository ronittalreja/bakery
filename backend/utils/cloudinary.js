const logger = require('../utils/logger').createLogger('cloudinary');
// File: backend/utils/cloudinary.js
const cloudinary = require('cloudinary').v2;
const multer = require('multer');

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Custom storage engine — per-store folders: monginis/stores/<storeId>/<type>/
// (multer-storage-cloudinary v2 doesn't return `path`/`public_id` in the shape
// our controllers expect, so we call upload_stream directly.)
const makeStorage = (type) => ({
  _handleFile(req, file, cb) {
    const storeId = req.body?.store_id || req.user?.store_id || req.store_id || 'unknown';
    const params = {
      folder: `monginis/stores/${storeId}/${type}`,
      resource_type: 'raw',
      allowed_formats: ['pdf', 'txt'],
      use_filename: false,
      unique_filename: false,
      public_id: `${type}-${Date.now()}-${Math.round(Math.random() * 1E9)}`
    };
    // Tee the stream: upload to Cloudinary AND keep the bytes on the file
    // object so controllers can parse req.file.buffer directly instead of
    // downloading the file back from Cloudinary (saves a round-trip/file).
    const chunks = [];
    file.stream.on('data', (c) => chunks.push(c));
    const stream = cloudinary.uploader.upload_stream(params, (err, result) => {
      if (err) {
        // Cloudinary is only the backup copy — the controller already has the
        // bytes via the buffer tee above (and email-source refs allow re-fetch).
        // A Cloudinary outage must not fail the whole document upload.
        logger.warn(`[cloudinary] upload failed for ${file.originalname}: ${err.message} — continuing buffer-only`);
        return cb(null, {
          fieldname: file.fieldname,
          filename: file.originalname || 'upload.pdf',
          originalname: file.originalname,
          mimetype: file.mimetype,
          path: null,
          url: null,
          secure_url: null,
          public_id: null,
          buffer: Buffer.concat(chunks),
        });
      }
      cb(null, {
        fieldname: file.fieldname,
        filename: result.public_id, // controllers bind this — must never be undefined
        originalname: file.originalname,
        mimetype: file.mimetype,
        path: result.secure_url,
        url: result.secure_url,
        secure_url: result.secure_url,
        public_id: result.public_id,
        version: result.version,
        format: result.format,
        resource_type: result.resource_type,
        bytes: result.bytes,
        buffer: Buffer.concat(chunks),
      });
    });
    file.stream.pipe(stream);
  },
  _removeFile(req, file, cb) {
    if (!file?.public_id) return cb(null);
    cloudinary.uploader.destroy(file.public_id, { resource_type: 'raw' }, cb);
  },
});

// Storage configurations
const creditNoteStorage = makeStorage('credit-notes');
const invoiceStorage = makeStorage('invoices');
const rosReceiptStorage = makeStorage('ros-receipts');

// Multer configurations
const creditNoteUpload = multer({
  storage: creditNoteStorage,
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['application/pdf', 'text/plain'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF and TXT files are allowed'), false);
    }
  },
  limits: {
    fileSize: 100 * 1024 * 1024 // 100MB — GRM/ledger CRDR PDFs exceed 10MB
  }
});

const invoiceUpload = multer({
  storage: invoiceStorage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'), false);
    }
  },
  limits: {
    fileSize: 100 * 1024 * 1024 // 100MB limit
  }
});

const rosReceiptUpload = multer({
  storage: rosReceiptStorage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'), false);
    }
  },
  limits: {
    fileSize: 100 * 1024 * 1024 // 100MB limit
  }
});

// Utility function to download file from Cloudinary for parsing
const downloadFileFromCloudinary = async (publicId) => {
  try {
    const axios = require('axios');
    const url = cloudinary.url(publicId, {
      resource_type: 'raw',
      secure: true
    });
    
    logger.debug('Downloading file from URL:', url);
    
    // Fetch the file using axios
    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 30000
    });
    
    return Buffer.from(response.data);
  } catch (error) {
    logger.error('Error downloading file from Cloudinary:', error);
    throw error;
  }
};

// Utility function to get file URL
const getFileUrl = (publicId) => {
  return cloudinary.url(publicId, {
    resource_type: 'raw',
    secure: true
  });
};

// Utility function to delete file from Cloudinary
const deleteFileFromCloudinary = async (publicId) => {
  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: 'raw'
    });
    return result;
  } catch (error) {
    logger.error('Error deleting file from Cloudinary:', error);
    throw error;
  }
};

module.exports = {
  cloudinary,
  creditNoteUpload,
  invoiceUpload,
  rosReceiptUpload,
  downloadFileFromCloudinary,
  getFileUrl,
  deleteFileFromCloudinary
};
