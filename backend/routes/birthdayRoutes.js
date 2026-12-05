
const express = require("express");
const router = express.Router();

const {
    registerBirthday,
    getBirthdayCustomers
} = require("../controllers/birthdayController");

// POST - Register customer
router.post("/register", registerBirthday);

// GET - Fetch all customers
router.get("/", getBirthdayCustomers);

module.exports = router;
