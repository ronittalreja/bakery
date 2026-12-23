// File: backend/routes/creditNotes.js
const express = require('express');
const router = express.Router();
const creditNoteController = require('../controllers/creditNoteController');
const multer = require('multer');
const { requestTimeout } = require('../utils/requestTimeout');
const { uploadLimiter } = require('../utils/uploadRateLimit');
const UPLOAD_TIMEOUT = 280000;

// Upload credit note file
router.post('/upload', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), creditNoteController.uploadCreditNote);

// Parse and process credit note
router.post('/parse', uploadLimiter, requestTimeout(UPLOAD_TIMEOUT), creditNoteController.parseCreditNote);

// Store parsed credit note
router.post('/store', creditNoteController.storeCreditNote);

// Get all credit notes with month filter
router.get('/', creditNoteController.getAllCreditNotes);

// Get total return charges (total loss) for a month
router.get('/total-loss', creditNoteController.getTotalReturnCharges);

// Get missing return dates for a month
router.get('/missing-dates', creditNoteController.getMissingReturnDates);

// Get credit notes from ROS receipts that don't exist in credit_notes table
router.get('/from-ros-receipts', creditNoteController.getCreditNotesFromRosReceipts);

// Get credit notes from credit_notes table that appear in ROS receipts (AC/EC/CN)
router.get('/in-ros', creditNoteController.getCreditNotesInRos);

// Get credit notes NOT in ROS receipts (uploaded via CRDR API)
router.get('/not-in-ros', creditNoteController.getCreditNotesNotInRos);

// MTD/YTD returns comparison across last 4 years
router.get('/year-comparison/:year', creditNoteController.getReturnsYearComparison);

// Get credit note details by ID
router.get('/:id', creditNoteController.getCreditNoteDetails);

// Update credit note status
router.patch('/:id/status', creditNoteController.updateCreditNoteStatus);

// Get credit note processing history
router.get('/history', creditNoteController.getCreditNoteHistory);

// Error handling middleware
router.use((err, req, res, next) => {
  console.error('Route error:', err.stack);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ success: false, error: err.message });
  }
  res.status(500).json({ success: false, error: 'Internal server error' });
});

module.exports = router;