
const db = require("../config/database");
const { istToday, addDays } = require("../utils/businessDates");

// ==========================================
// POST - Register Birthday / Anniversary
// ==========================================

const registerBirthday = async (req, res) => {
    try {
        const {
            eventType,
            whatsappNumber,
            lovedOneName,
            partnerName,
            storeCode,
            store_id: bodyStoreId,
            eventDate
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

        // Resolve which store this registration belongs to (optional)
        let storeId = null;
        if (bodyStoreId) {
            storeId = parseInt(bodyStoreId, 10) || null;
        } else if (storeCode) {
            const [stores] = await db.execute(
                'SELECT id FROM stores WHERE store_code = ?',
                [storeCode]
            );
            storeId = stores.length > 0 ? stores[0].id : null;
        }

        // Resolve event date in IST: 'today', 'tomorrow', or a YYYY-MM-DD date
        let resolvedEventDate = null;
        if (eventDate === 'today') {
            resolvedEventDate = istToday();
        } else if (eventDate === 'tomorrow') {
            resolvedEventDate = addDays(istToday(), 1);
        } else if (typeof eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(eventDate) && !isNaN(new Date(eventDate).getTime())) {
            resolvedEventDate = eventDate;
        }

        // Insert registration
        const [result] = await db.execute(
            `INSERT INTO birthday_customers
            (event_type, whatsapp_number, loved_one_name, partner_name, event_date, store_id)
            VALUES (?, ?, ?, ?, ?, ?)`,
            [
                eventType,
                whatsappNumber,
                firstName,
                secondName,
                resolvedEventDate,
                storeId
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
                partner_name: secondName,
                event_date: resolvedEventDate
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
        // Each store sees its own list; super_admin sees all (or ?store_id=)
        const role = req.user?.mappedRole || req.user?.role;
        const isAdmin = role === 'super_admin' || role === 'admin';
        const params = [];
        let storeFilter = '';

        if (isAdmin) {
            if (req.query.store_id) {
                storeFilter = 'WHERE store_id = ?';
                params.push(parseInt(req.query.store_id, 10));
            }
        } else {
            const storeId = req.user?.store_id || req.store_id;
            if (!storeId) {
                return res.status(400).json({ success: false, message: "Store ID is required" });
            }
            storeFilter = 'WHERE store_id = ?';
            params.push(storeId);
        }

        const [rows] = await db.execute(`
            SELECT
                id,
                event_type,
                whatsapp_number,
                loved_one_name,
                partner_name,
                event_date,
                store_id,

                DATE_FORMAT(
                    CONVERT_TZ(opted_in_at, '+00:00', '+05:30'),
                    '%Y-%m-%dT%H:%i:%s+05:30'
                ) AS opted_in_at,

                DATE_FORMAT(
                    CONVERT_TZ(created_at, '+00:00', '+05:30'),
                    '%Y-%m-%dT%H:%i:%s+05:30'
                ) AS created_at

            FROM birthday_customers
            ${storeFilter}
            ORDER BY created_at DESC
        `, params);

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
