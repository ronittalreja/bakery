
const express = require("express");
const router = express.Router();

const {
    registerBirthday,
    getBirthdayCustomers
} = require("../controllers/birthdayController");
const { auth } = require("../middleware/auth");

// POST - Register customer (public - used by WhatsApp/landing page)
router.post("/register", registerBirthday);

// GET - Fetch customers (authenticated, filtered by store)
router.get("/", auth, getBirthdayCustomers);

module.exports = router;
