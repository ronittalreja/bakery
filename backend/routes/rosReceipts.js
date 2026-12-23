const express = require('express');
const rosReceiptController = require('../controllers/rosReceiptController');
const { rosReceiptUpload } = require('../utils/cloudinary');
const { requestTimeout } = require('../utils/requestTimeout');
const { uploadLimiter } = require('../utils/uploadRateLimit');
const UPLOAD_TIMEOUT = 280000;

const router = express.Router();

// Get all ROS receipts
router.get('/', rosReceiptController.getAllRosReceipts);

// Get ROS receipt by ID
router.get('/:id', rosReceiptController.getRosReceiptById);

// Upload ROS receipt
router.post('/upload', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), rosReceiptUpload.single('rosReceipt'), rosReceiptController.uploadRosReceipt);

// Preview ROS receipt
router.post('/preview', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), rosReceiptUpload.single('rosReceipt'), rosReceiptController.previewRosReceipt);

module.exports = router;
