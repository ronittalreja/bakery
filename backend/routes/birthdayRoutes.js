
const express = require("express");
const router = express.Router();

const {
    registerBirthday,
    manualRegisterBirthday,
    getBirthdayCustomers,
    getMessagePreview,
    sendBirthdayWhatsApp,
    sendBulkBirthdayWhatsApp
} = require("../controllers/birthdayController");
const { auth } = require("../middleware/auth");

// POST - Register customer (public - used by WhatsApp/landing page)
router.post("/register", registerBirthday);

// POST - Manual entry by staff (authenticated, store-scoped, explicit date)
router.post("/manual", auth, manualRegisterBirthday);

// GET - Fetch customers (authenticated, filtered by store)
router.get("/", auth, getBirthdayCustomers);

// POST - Send a WhatsApp birthday/anniversary wish to one registration
router.post("/whatsapp/bulk", auth, sendBulkBirthdayWhatsApp);
router.post("/:id/whatsapp", auth, sendBirthdayWhatsApp);

// GET - Preview the composed promo message for one registration
router.get("/:id/message-preview", auth, getMessagePreview);

module.exports = router;
