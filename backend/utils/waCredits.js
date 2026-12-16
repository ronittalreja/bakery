// Per-store WhatsApp message credits.
// Each store gets MONTHLY_ALLOWANCE free credits every month; unused balance
// carries over. Admin top-ups add to balance/allocated and are tracked in
// total_added. One credit is consumed per successfully sent message.

const db = require('../config/database');

const MONTHLY_ALLOWANCE = 100;

const currentIstMonth = () => {
    const parts = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
    }).formatToParts(new Date());
    const year = parts.find((p) => p.type === 'year').value;
    const month = parts.find((p) => p.type === 'month').value;
    return `${year}-${month}`;
};

let tableEnsured = false;
const ensureTable = async () => {
    if (tableEnsured) return;
    await db.execute(`CREATE TABLE IF NOT EXISTS store_wa_credits (
        store_id INT PRIMARY KEY,
        balance INT NOT NULL DEFAULT ${MONTHLY_ALLOWANCE},
        allocated INT NOT NULL DEFAULT ${MONTHLY_ALLOWANCE},
        total_added INT NOT NULL DEFAULT 0,
        last_month CHAR(7) NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    tableEnsured = true;
};

// Returns { balance, allocated, total_added, used } — applies the monthly
// +100 allowance lazily if the stored month is stale.
const getCredits = async (storeId) => {
    await ensureTable();
    const month = currentIstMonth();

    const [rows] = await db.execute(
        'SELECT * FROM store_wa_credits WHERE store_id = ?',
        [storeId]
    );

    if (!rows.length) {
        await db.execute(
            'INSERT INTO store_wa_credits (store_id, balance, allocated, total_added, last_month) VALUES (?, ?, ?, 0, ?)',
            [storeId, MONTHLY_ALLOWANCE, MONTHLY_ALLOWANCE, month]
        );
        return {
            balance: MONTHLY_ALLOWANCE,
            allocated: MONTHLY_ALLOWANCE,
            total_added: 0,
            used: 0,
        };
    }

    const row = rows[0];
    if (row.last_month !== month) {
        const balance = row.balance + MONTHLY_ALLOWANCE;
        const allocated = row.allocated + MONTHLY_ALLOWANCE;
        await db.execute(
            'UPDATE store_wa_credits SET balance = ?, allocated = ?, last_month = ? WHERE store_id = ?',
            [balance, allocated, month, storeId]
        );
        return {
            balance,
            allocated,
            total_added: row.total_added,
            used: allocated - balance,
        };
    }

    return {
        balance: row.balance,
        allocated: row.allocated,
        total_added: row.total_added,
        used: row.allocated - row.balance,
    };
};

// Decrement one credit. Returns false when the store is out.
const consumeCredit = async (storeId) => {
    await ensureTable();
    const [result] = await db.execute(
        'UPDATE store_wa_credits SET balance = GREATEST(balance - 1, 0) WHERE store_id = ? AND balance > 0',
        [storeId]
    );
    return result.affectedRows > 0;
};

// Admin top-up: adds to balance, allocated, and the added-credits tracker.
const addCredits = async (storeId, amount) => {
    await ensureTable();
    // Ensure the row exists (applies monthly allowance if needed)
    await getCredits(storeId);
    const n = Math.floor(Number(amount));
    if (!Number.isFinite(n) || n <= 0) {
        return { success: false, error: 'Amount must be a positive number' };
    }
    await db.execute(
        'UPDATE store_wa_credits SET balance = balance + ?, allocated = allocated + ?, total_added = total_added + ? WHERE store_id = ?',
        [n, n, n, storeId]
    );
    return { success: true, added: n };
};

// Aggregate view for admins (all stores combined)
const getCreditsSummary = async () => {
    await ensureTable();
    const month = currentIstMonth();
    // Apply monthly rollover for every store row before summing
    await db.execute(
        'UPDATE store_wa_credits SET balance = balance + ?, allocated = allocated + ?, last_month = ? WHERE last_month <> ?',
        [MONTHLY_ALLOWANCE, MONTHLY_ALLOWANCE, month, month]
    );
    const [rows] = await db.execute(
        'SELECT COALESCE(SUM(balance),0) AS balance, COALESCE(SUM(allocated),0) AS allocated, COALESCE(SUM(total_added),0) AS total_added FROM store_wa_credits'
    );
    const r = rows[0] || {};
    return {
        balance: Number(r.balance || 0),
        allocated: Number(r.allocated || 0),
        total_added: Number(r.total_added || 0),
        used: Number(r.allocated || 0) - Number(r.balance || 0),
    };
};

module.exports = {
    MONTHLY_ALLOWANCE,
    getCredits,
    consumeCredit,
    addCredits,
    getCreditsSummary,
};
