
const db = require("../config/database");

// ==========================================
// POST - Register Birthday / Anniversary
// ==========================================

const registerBirthday = async (req, res) => {
    try {
        const {
            eventType,
            whatsappNumber,
            lovedOneName,
            partnerName
        } = req.body;

        // Validate event type
        if (!["birthday", "anniversary"].includes(eventType)) {
            return res.status(400).json({
                success: false,
                message: "Event type must be birthday or anniversary"
            });
        }

        // Validate WhatsApp number
        if (!whatsappNumber || !/^\+91[6-9]\d{9}$/.test(whatsappNumber)) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid Indian WhatsApp number"
            });
        }

        // Validate names
        if (!lovedOneName || !lovedOneName.trim()) {
            return res.status(400).json({
                success: false,
                message: "Name is required"
            });
        }

        if (
            eventType === "anniversary" &&
            (!partnerName || !partnerName.trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Both names are required for an anniversary"
            });
        }

        const firstName = lovedOneName.trim();
        const secondName =
            eventType === "anniversary" ? partnerName.trim() : null;

        // Insert registration
        const [result] = await db.execute(
            `INSERT INTO birthday_customers
            (event_type, whatsapp_number, loved_one_name, partner_name)
            VALUES (?, ?, ?, ?)`,
            [
                eventType,
                whatsappNumber,
                firstName,
                secondName
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Registration successful!",
            data: {
                id: result.insertId,
                event_type: eventType,
                whatsapp_number: whatsappNumber,
                loved_one_name: firstName,
                partner_name: secondName
            }
        });

    } catch (error) {
        console.error("Birthday registration error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to register. Please try again."
        });
    }
};


// ==========================================
// GET - Get All Birthday / Anniversary Records
// Dates returned in IST
// ==========================================

const getBirthdayCustomers = async (req, res) => {
    try {
        const [rows] = await db.execute(`
            SELECT
                id,
                event_type,
                whatsapp_number,
                loved_one_name,
                partner_name,

                DATE_FORMAT(
                    CONVERT_TZ(opted_in_at, '+00:00', '+05:30'),
                    '%Y-%m-%dT%H:%i:%s+05:30'
                ) AS opted_in_at,

                DATE_FORMAT(
                    CONVERT_TZ(created_at, '+00:00', '+05:30'),
                    '%Y-%m-%dT%H:%i:%s+05:30'
                ) AS created_at

            FROM birthday_customers
            ORDER BY created_at DESC
        `);

        return res.status(200).json({
            success: true,
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("Get birthday customers error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch registrations"
        });
    }
};


module.exports = {
    registerBirthday,
    getBirthdayCustomers
};
