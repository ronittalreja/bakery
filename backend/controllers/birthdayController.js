
const db = require("../config/database");

// ==========================================
// POST - REGISTER BIRTHDAY CUSTOMER
// ==========================================

exports.registerBirthday = async (req, res) => {
    try {
        const { whatsappNumber, lovedOneName } = req.body;

        if (!whatsappNumber || !lovedOneName) {
            return res.status(400).json({
                success: false,
                message: "Both fields are required"
            });
        }

        const cleanNumber = whatsappNumber.replace(/[\s()-]/g, "");
        const cleanName = lovedOneName.trim();

        if (!/^\+[1-9]\d{7,14}$/.test(cleanNumber)) {
            return res.status(400).json({
                success: false,
                message: "Enter number with country code. Example: +919876543210"
            });
        }

        if (!cleanName || cleanName.length > 150) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid name"
            });
        }

        const [result] = await db.execute(
            `INSERT INTO birthday_customers
            (whatsapp_number, loved_one_name)
            VALUES (?, ?)`,
            [cleanNumber, cleanName]
        );

        return res.status(201).json({
            success: true,
            message: "Registration successful!",
            data: {
                id: result.insertId,
                whatsappNumber: cleanNumber,
                lovedOneName: cleanName
            }
        });

    } catch (error) {
        console.error("Birthday API Error:", error);

        return res.status(500).json({
            success: false,
            message: "Registration failed"
        });
    }
};


// ==========================================
// GET - FETCH ALL BIRTHDAY CUSTOMERS
// ==========================================

exports.getBirthdayCustomers = async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT
                id,
                whatsapp_number,
                loved_one_name,
                opted_in_at,
                created_at
            FROM birthday_customers
            ORDER BY created_at DESC`
        );

        return res.status(200).json({
            success: true,
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("Get Birthday Customers Error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch birthday customers"
        });
    }
};
