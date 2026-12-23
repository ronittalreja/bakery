const express = require('express');
const router = express.Router();
const { invoiceUpload } = require('../utils/cloudinary');
const { requestTimeout } = require('../utils/requestTimeout');
const { uploadLimiter } = require('../utils/uploadRateLimit');
// Upload/parse endpoints can legitimately run for minutes on large PDFs
// (Cloudinary + worker parse + per-item inserts) — cap at ~4.7min so a
// stuck call fails cleanly instead of hanging forever.
const UPLOAD_TIMEOUT = 280000;
const {
  parseMultipleInvoices,
  uploadInvoice,
  uploadMultipleInvoices,
  verifyInvoice,
  checkInvoice,
  getInvoicesByMonth,
  getTotalPackingMaterialCosts,
  getInvoiceById,
  getInvoiceItems,
  updateInvoiceStatus,
  getInvoicesFromRosReceipts
} = require('../controllers/invoiceController');

// Upload invoice
router.post('/upload', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), invoiceUpload.single('file'), uploadInvoice);

// Upload multiple invoices from PDF
router.post('/upload-multiple', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), invoiceUpload.single('file'), uploadMultipleInvoices);

// Parse multiple invoices from PDF
router.post('/parse', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), invoiceUpload.single('file'), parseMultipleInvoices);

// Verify invoice
router.post('/verify', verifyInvoice);

// Check invoice (preview)
router.post('/check', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), invoiceUpload.single('file'), checkInvoice);

// Get invoices by month (for payments page)
router.get('/', getInvoicesByMonth);

// Get total packing material costs for a month
router.get('/packing-material-total', getTotalPackingMaterialCosts);

// Get invoices from ROS receipts that don't exist in invoices table
router.get('/from-ros-receipts', getInvoicesFromRosReceipts);

// Get invoice by ID (for payments page)
router.get('/:id', getInvoiceById);

// Get invoice items (for payments page)
router.get('/:id/items', getInvoiceItems);

// Update invoice status (for payments page)
router.patch('/:id/status', updateInvoiceStatus);

module.exports = router;