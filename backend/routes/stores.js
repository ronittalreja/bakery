// Store Routes
const express = require('express');
const router = express.Router();
const storeController = require('../controllers/storeController');

// Mutations are restricted to super_admin (mappedRole covers legacy 'admin' role)
const superAdminOnly = (req, res, next) => {
  const role = req.user?.mappedRole || req.user?.role;
  if (role !== 'super_admin') {
    return res.status(403).json({ success: false, error: 'Super admin only' });
  }
  next();
};

// Get all stores (filtered by user role)
router.get('/', storeController.getAllStores);

// Get store by ID
router.get('/:id', storeController.getStoreById);

// Create new store (Super admin only)
router.post('/', superAdminOnly, storeController.createStore);

// Update store (Super admin only)
router.put('/:id', superAdminOnly, storeController.updateStore);

// Delete store (Super admin only)
router.delete('/:id', superAdminOnly, storeController.deleteStore);

// WhatsApp message credits for a store
router.get('/:id/credits', storeController.getStoreCredits);
router.post('/:id/credits', superAdminOnly, storeController.addStoreCredits);

// Get users for a store
router.get('/:storeId/users', storeController.getStoreUsers);

// Assign user to store (Super admin only)
router.post('/assign-user', superAdminOnly, storeController.assignUserToStore);

module.exports = router;
