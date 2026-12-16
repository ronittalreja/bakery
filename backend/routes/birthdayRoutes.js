
const express = require("express");
const router = express.Router();

const {
    registerBirthday,
    manualRegisterBirthday,
    getBirthdayCustomers,
    getMessagePreview,
    sendBirthdayWhatsApp,
    sendBulkBirthdayWhatsApp,
    getMessageHistory,
    getMessageCredits,
    getFormUrl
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

// GET - WhatsApp credits remaining for the caller's scope
router.get("/credits", auth, getMessageCredits);

// GET - Public birthday form link token for the caller's store (QR)
router.get("/form-url", auth, getFormUrl);

// GET - WhatsApp message delivery history
router.get("/history", auth, getMessageHistory);

// GET - Preview the composed promo message for one registration
router.get("/:id/message-preview", auth, getMessagePreview);

module.exports = router;
