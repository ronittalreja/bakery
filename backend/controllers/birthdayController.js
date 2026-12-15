
const db = require("../config/database");
const { istToday, addDays, istDateString } = require("../utils/businessDates");
const { sendWhatsAppMessage, isConfigured: whatsappConfigured } = require("../utils/whatsapp");

// ==========================================
// SCHEMA HELPERS (lazy, idempotent)
// ==========================================

let customerColsEnsured = false;
const ensureCustomerColumns = async () => {
    if (customerColsEnsured) return;
    for (const ddl of [
        'ALTER TABLE birthday_customers ADD COLUMN celebration_month TINYINT NULL',
        'ALTER TABLE birthday_customers ADD COLUMN celebration_day TINYINT NULL',
        'ALTER TABLE birthday_customers ADD COLUMN reminder_sent_at DATETIME NULL',
    ]) {
        try {
            await db.execute(ddl);
        } catch (e) {
            if (e.code !== 'ER_DUP_FIELDNAME') throw e;
        }
    }
    customerColsEnsured = true;
};

let storeColsEnsured = false;
const ensureStoreColumns = async () => {
    if (storeColsEnsured) return;
    for (const col of ['swiggy_link', 'zomato_link']) {
        try {
            await db.execute(`ALTER TABLE stores ADD COLUMN ${col} VARCHAR(500) NULL`);
        } catch (e) {
            if (e.code !== 'ER_DUP_FIELDNAME') throw e;
        }
    }
    storeColsEnsured = true;
};

const MONTH_NAMES = ["", "January","February","March","April","May","June","July","August","September","October","November","December"];

// Timing text from the saved event_date (the day they celebrate/buy).
// "today" / "tomorrow" / "in N days (14 March)" / "on 14 March"
const dateTiming = (dateStr) => {
    const d = istDateString(dateStr);
    if (!d) return { timingText: "soon" };
    const today = istToday();
    if (d === today) return { timingText: "today" };
    if (d === addDays(today, 1)) return { timingText: "tomorrow" };
    if (d < today) return { timingText: "recently" };

    const daysUntil = Math.round((new Date(`${d}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
    const label = new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", {
        day: "numeric", month: "long", timeZone: "UTC"
    });
    return {
        timingText: daysUntil <= 30 ? `in ${daysUntil} days (${label})` : `on ${label}`
    };
};

const celebrationTiming = (record) => {
    if (record.event_date) return dateTiming(record.event_date);
    const month = record.celebration_month, day = record.celebration_day;
    if (!month || !day) return { timingText: "soon" };

    const today = istToday();
    const [ty, tm, td] = today.split('-').map(Number);
    let year = ty;
    if (month < tm || (month === tm && day < td)) year += 1;

    const occDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return dateTiming(occDate);
};

// ==========================================
// POST - Register Birthday / Anniversary
// ==========================================

const registerBirthday = async (req, res) => {
    try {
        await ensureCustomerColumns();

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

        // Resolve purchase-timing date in IST: 'today', 'tomorrow', or a YYYY-MM-DD date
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

        // If the celebration is today or tomorrow, the "one day before" reminder
        // window is already open - fire it right after responding.
        if (resolvedEventDate && resolvedEventDate <= addDays(istToday(), 1)) {
            const newId = result.insertId;
            setImmediate(() => sendReminderForRecord(newId, 'auto-register'));
        }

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
        await ensureCustomerColumns();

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
                celebration_month,
                celebration_day,
                reminder_sent_at,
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

// ==========================================
// POST /api/birthdays/manual - staff entry with explicit date picker.
// Same payload as /register plus a YYYY-MM-DD eventDate; store scope comes
// from the logged-in user (admins may pass store_id/storeCode).
const manualRegisterBirthday = async (req, res) => {
    const role = req.user?.mappedRole || req.user?.role;
    const isAdmin = role === 'super_admin' || role === 'admin';

    const body = { ...(req.body || {}) };
    if (!isAdmin) {
        body.store_id = req.user?.store_id || req.store_id || body.store_id;
        delete body.storeCode;
    } else if (!body.store_id && !body.storeCode) {
        body.store_id = req.user?.store_id || req.store_id || undefined;
    }
    req.body = body;
    return registerBirthday(req, res);
};


// ==========================================
// WHATSAPP MESSAGING
// ==========================================

const ensureLogTable = async () => {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS whatsapp_message_log (
            id INT AUTO_INCREMENT PRIMARY KEY,
            store_id INT NULL,
            birthday_customer_id INT NULL,
            recipient VARCHAR(20) NOT NULL,
            event_type VARCHAR(20) NULL,
            message_type VARCHAR(20) NULL,
            status VARCHAR(20) NOT NULL,
            wa_message_id VARCHAR(100) NULL,
            error TEXT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_birthday_customer (birthday_customer_id),
            INDEX idx_store (store_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
};

const getStoreDetails = async (storeId) => {
    const fallback = {
        name: "Monginis",
        phone: process.env.STORE_PHONE || "",
        address: process.env.STORE_ADDRESS || "",
        swiggyLink: process.env.STORE_SWIGGY_LINK || "",
        zomatoLink: process.env.STORE_ZOMATO_LINK || ""
    };
    if (!storeId) return fallback;
    try {
        await ensureStoreColumns();
        const [rows] = await db.execute(
            'SELECT store_name, contact_phone, address, city, state, pincode, swiggy_link, zomato_link FROM stores WHERE id = ?',
            [storeId]
        );
        if (!rows.length) return fallback;
        const s = rows[0];
        const addressParts = [s.address, s.city, s.state, s.pincode].filter(Boolean);
        return {
            name: s.store_name || fallback.name,
            phone: s.contact_phone || fallback.phone,
            address: addressParts.join(', ') || fallback.address,
            swiggyLink: s.swiggy_link || fallback.swiggyLink,
            zomatoLink: s.zomato_link || fallback.zomatoLink
        };
    } catch {
        return fallback;
    }
};

const getStoreName = async (storeId) => (await getStoreDetails(storeId)).name;

const displayName = (record) =>
    record.event_type === 'anniversary'
        ? `${record.loved_one_name} & ${record.partner_name || ''}`.trim()
        : record.loved_one_name;

const occasionLabel = (record) =>
    record.event_type === 'anniversary' ? 'anniversary' : 'birthday';

// Default promotional reminder message; staff can override from the UI.
const composeMessage = (record, store) => {
    const { timingText } = celebrationTiming(record);
    const name = displayName(record);
    const isAnniversary = record.event_type === 'anniversary';
    const emoji = isAnniversary ? '💐' : '🎂';
    const noun = isAnniversary ? 'anniversary' : 'birthday';

    const lines = [
        `${emoji} Reminder: It's ${name}'s ${noun} ${timingText}!`,
        ``,
        `Make it memorable with a fresh cake from ${store.name}!`,
    ];
    if (store.phone) lines.push(`📞 Order now: ${store.phone}`);
    if (store.address) lines.push(`📍 Visit us: ${store.address}`);
    if (store.swiggyLink) lines.push(`🛵 Swiggy: ${store.swiggyLink}`);
    if (store.zomatoLink) lines.push(`🍕 Zomato: ${store.zomatoLink}`);
    lines.push(``, `Order early — freshly baked cakes sell out fast! 🍰`);

    return lines.join('\n');
};

// Personalize a custom campaign message with per-recipient tokens.
const personalizeMessage = (template, record, store) => {
    const name = displayName(record);
    return String(template)
        .replace(/\{\{?name\}?\}/gi, name)
        .replace(/\{\{?first_name\}?\}/gi, record.loved_one_name || '')
        .replace(/\{\{?partner\}?\}/gi, record.partner_name || '')
        .replace(/\{\{?occasion\}?\}/gi, occasionLabel(record))
        .replace(/\{\{?store\}?\}/gi, store.name)
        .replace(/\{\{?store_phone\}?\}/gi, store.phone)
        .replace(/\{\{?store_address\}?\}/gi, store.address);
};

const templateParamsFor = (record, store) => [
    `${occasionLabel(record) === 'anniversary' ? 'Anniversary' : 'Birthday'} - ${displayName(record)}`,
    celebrationTiming(record).timingText,
    `${store.name}${store.phone ? ` · ${store.phone}` : ''}`
];

const recordLog = async ({ storeId, customerId, recipient, eventType, messageType, result }) => {
    try {
        await ensureLogTable();
        await db.execute(
            `INSERT INTO whatsapp_message_log
             (store_id, birthday_customer_id, recipient, event_type, message_type, status, wa_message_id, error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                storeId, customerId, recipient, eventType, messageType,
                result.success ? 'sent' : 'failed',
                result.messageId || null,
                result.success ? null : (result.error || 'Unknown error').slice(0, 1000)
            ]
        );
    } catch (e) {
        console.error('whatsapp_message_log insert failed:', e.message);
    }
};

const loadRecordForUser = async (req, res, id) => {
    const role = req.user?.mappedRole || req.user?.role;
    const isAdmin = role === 'super_admin' || role === 'admin';
    const storeId = req.user?.store_id || req.store_id;

    const [rows] = isAdmin
        ? await db.execute('SELECT * FROM birthday_customers WHERE id = ?', [id])
        : await db.execute('SELECT * FROM birthday_customers WHERE id = ? AND store_id = ?', [id, storeId]);

    if (!rows.length) {
        res.status(404).json({ success: false, message: "Registration not found" });
        return null;
    }
    return rows[0];
};

// Scope helper for bulk: returns { where, params } for the caller's store
const bulkScope = (req) => {
    const role = req.user?.mappedRole || req.user?.role;
    const isAdmin = role === 'super_admin' || role === 'admin';
    if (isAdmin) {
        const target = req.body?.store_id || req.body?.storeId;
        return target
            ? { where: 'store_id = ?', params: [parseInt(target, 10)] }
            : { where: '1=1', params: [] };
    }
    const storeId = req.user?.store_id || req.store_id;
    return { where: 'store_id = ?', params: [storeId] };
};

const sendOne = async (record, customMessage) => {
    const store = await getStoreDetails(record.store_id);
    const text = customMessage
        ? personalizeMessage(customMessage, record, store)
        : composeMessage(record, store);

    const result = await sendWhatsAppMessage({
        to: record.whatsapp_number,
        text,
        templateParams: templateParamsFor(record, store)
    });

    await recordLog({
        storeId: record.store_id,
        customerId: record.id,
        recipient: record.whatsapp_number,
        eventType: record.event_type,
        messageType: customMessage
            ? (process.env.WHATSAPP_TEMPLATE_NAME ? 'campaign_template' : 'campaign')
            : (process.env.WHATSAPP_TEMPLATE_NAME ? 'template' : 'text'),
        result
    });

    return { record, store, text, result };
};

// GET /api/birthdays/:id/message-preview - composed promo text for the modal
const getMessagePreview = async (req, res) => {
    try {
        const record = await loadRecordForUser(req, res, req.params.id);
        if (!record) return;
        const store = await getStoreDetails(record.store_id);
        res.json({
            success: true,
            message: composeMessage(record, store),
            record: {
                id: record.id,
                name: displayName(record),
                event_type: record.event_type,
                whatsapp_number: record.whatsapp_number,
                celebration_month: record.celebration_month,
                celebration_day: record.celebration_day
            }
        });
    } catch (error) {
        console.error('getMessagePreview error:', error);
        res.status(500).json({ success: false, message: "Failed to build preview" });
    }
};

// POST /api/birthdays/:id/whatsapp  { message?: string }
const sendBirthdayWhatsApp = async (req, res) => {
    try {
        const record = await loadRecordForUser(req, res, req.params.id);
        if (!record) return;

        const customMessage = typeof req.body?.message === 'string' && req.body.message.trim()
            ? req.body.message.trim()
            : null;
        const { text, result } = await sendOne(record, customMessage);

        if (!result.configured) {
            return res.status(503).json({
                success: false,
                configured: false,
                error: result.error,
                waMeLink: `https://wa.me/${String(record.whatsapp_number).replace(/[^\d]/g, '')}?text=${encodeURIComponent(text)}`
            });
        }

        if (!result.success) {
            return res.status(502).json({ success: false, error: result.error });
        }

        res.json({ success: true, message: "WhatsApp message sent", messageId: result.messageId });
    } catch (error) {
        console.error('sendBirthdayWhatsApp error:', error);
        res.status(500).json({ success: false, message: "Failed to send WhatsApp message" });
    }
};

// POST /api/birthdays/whatsapp/bulk
//   { ids?: number[] }              - send to specific registrations
//   { all: true, eventType?, store_id? } - campaign to every registration in scope
//   { message?: string }            - optional custom text; tokens {{name}} {{first_name}}
//                                    {{partner}} {{occasion}} {{store}} {{store_phone}} {{store_address}}
const sendBulkBirthdayWhatsApp = async (req, res) => {
    try {
        await ensureCustomerColumns();

        const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
        const sendAll = req.body?.all === true;
        const customMessage = typeof req.body?.message === 'string' && req.body.message.trim()
            ? req.body.message.trim()
            : null;
        const eventType = ["birthday", "anniversary"].includes(req.body?.eventType) ? req.body.eventType : null;

        if (!sendAll && !ids.length) {
            return res.status(400).json({ success: false, message: "Provide ids[] or all:true" });
        }

        const scope = bulkScope(req);
        let records;

        if (sendAll) {
            const conditions = [scope.where];
            const params = [...scope.params];
            if (eventType) {
                conditions.push('event_type = ?');
                params.push(eventType);
            }
            const [rows] = await db.execute(
                `SELECT * FROM birthday_customers WHERE ${conditions.join(' AND ')} LIMIT 500`,
                params
            );
            records = rows;
        } else {
            if (ids.length > 200) {
                return res.status(400).json({ success: false, message: "Maximum 200 recipients per batch (use all:true for campaigns)" });
            }
            const placeholders = ids.map(() => '?').join(',');
            const [rows] = scope.where === '1=1'
                ? await db.execute(`SELECT * FROM birthday_customers WHERE id IN (${placeholders})`, ids)
                : await db.execute(`SELECT * FROM birthday_customers WHERE id IN (${placeholders}) AND ${scope.where}`, [...ids, ...scope.params]);
            records = rows;
        }

        if (!records.length) {
            return res.status(404).json({ success: false, message: "No matching registrations found" });
        }

        const results = [];
        for (const record of records) {
            try {
                const { result } = await sendOne(record, customMessage);
                results.push({
                    id: record.id,
                    name: displayName(record),
                    success: Boolean(result.success),
                    error: result.success ? null : (result.error || 'Not configured')
                });
            } catch (e) {
                results.push({
                    id: record.id,
                    name: displayName(record),
                    success: false,
                    error: e.message
                });
            }

            // Be gentle with the API - small delay between sends
            await new Promise(r => setTimeout(r, 250));
        }

        const sent = results.filter(r => r.success).length;
        res.json({
            success: true,
            summary: { total: results.length, sent, failed: results.length - sent },
            results
        });
    } catch (error) {
        console.error('sendBulkBirthdayWhatsApp error:', error);
        res.status(500).json({ success: false, message: "Failed to send bulk WhatsApp messages" });
    }
};

// Send the day-before (or day-of) promotional reminder for one registration.
// Marks reminder_sent_at on success so the daily job never double-sends.
const sendReminderForRecord = async (id, source = 'manual') => {
    try {
        await ensureCustomerColumns();
        const [rows] = await db.execute('SELECT * FROM birthday_customers WHERE id = ?', [id]);
        const record = rows[0];
        if (!record || record.reminder_sent_at) return { sent: false, reason: 'already_sent_or_missing' };

        const eventDate = istDateString(record.event_date);
        const today = istToday();
        // Only send inside the reminder window: day before through the day itself
        if (!eventDate || eventDate < today || eventDate > addDays(today, 1)) {
            return { sent: false, reason: 'outside_window' };
        }

        const { result } = await sendOne(record, null);
        if (result.success) {
            await db.execute('UPDATE birthday_customers SET reminder_sent_at = NOW() WHERE id = ?', [id]);
        }
        console.log(`[birthday-reminder] ${source} id=${id} ${record.loved_one_name}: ${result.success ? 'sent' : 'failed - ' + result.error}`);
        return { sent: Boolean(result.success), error: result.error };
    } catch (e) {
        console.error(`[birthday-reminder] id=${id} error:`, e.message);
        return { sent: false, error: e.message };
    }
};

// Daily sweep (called by jobs/birthdayReminderJob.js):
//  - event_date = tomorrow  -> "one day before" reminder
//  - event_date = today and never reminded -> day-of reminder
const processBirthdayReminders = async () => {
    await ensureCustomerColumns();
    const today = istToday();
    const tomorrow = addDays(today, 1);

    const [rows] = await db.execute(
        `SELECT id FROM birthday_customers
         WHERE reminder_sent_at IS NULL
           AND event_date IS NOT NULL
           AND event_date IN (?, ?)`,
        [today, tomorrow]
    );

    let sent = 0, failed = 0;
    for (const row of rows) {
        const r = await sendReminderForRecord(row.id, 'daily-job');
        if (r.sent) sent++; else failed++;
        await new Promise(res => setTimeout(res, 250));
    }
    console.log(`[birthday-reminder] daily sweep: ${rows.length} candidates, ${sent} sent, ${failed} failed/skipped`);
    return { candidates: rows.length, sent, failed };
};

module.exports = {
    registerBirthday,
    getBirthdayCustomers,
    manualRegisterBirthday,
    getMessagePreview,
    sendBirthdayWhatsApp,
    sendBulkBirthdayWhatsApp,
    sendReminderForRecord,
    processBirthdayReminders,
    composeMessage,
    whatsappConfigured
};
