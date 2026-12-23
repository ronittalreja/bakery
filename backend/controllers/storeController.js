// Store Controller
// Manages store CRUD operations and user assignments

const db = require('../config/database');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { getCredits, addCredits } = require('../utils/waCredits');
const { purgeStoreData } = require('../utils/purgeStore');
const { invalidateStore } = require('../utils/storeStatus');

const newBirthdayToken = () => crypto.randomBytes(16).toString('hex');

let storeLinkColsEnsured = false;
const ensureStoreLinkColumns = async () => {
  if (storeLinkColsEnsured) return;
  for (const col of ['zomato_link', 'swiggy_link', 'gmaps_link']) {
    try {
      await db.execute(`ALTER TABLE stores ADD COLUMN ${col} VARCHAR(500) NULL`);
    } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME') throw e;
    }
  }
  try {
    await db.execute('ALTER TABLE stores ADD COLUMN birthday_token VARCHAR(64) NULL');
  } catch (e) {
    if (e.code !== 'ER_DUP_FIELDNAME') throw e;
  }
  // Backfill tokens for stores created before this column existed
  const [missing] = await db.execute(
    'SELECT id FROM stores WHERE birthday_token IS NULL OR birthday_token = \'\''
  );
  for (const row of missing) {
    await db.execute('UPDATE stores SET birthday_token = ? WHERE id = ?', [newBirthdayToken(), row.id]);
  }
  storeLinkColsEnsured = true;
};

/**
 * Get all stores
 * - Super admins see all stores
 * - Area/Regional managers see their assigned stores
 * - Store managers see only their store
 */
const getAllStores = async (req, res) => {
  try {
    await ensureStoreLinkColumns();
    const user = req.user;
    
    // If no user (unauthenticated), return only active stores
    if (!user) {
      const connection = await db.getConnection();
      const [rows] = await connection.query('SELECT * FROM stores WHERE status = ?', ['active']);
      connection.release();
      return res.json(rows);
    }
    
    // Super admins see ALL stores (including inactive) so they can manage
    // the on/off switch; everyone else only sees active stores.
    const userRoleEarly = user?.mappedRole || user?.role;
    const isSuperAdmin = userRoleEarly === 'super_admin';

    let query = isSuperAdmin ? 'SELECT * FROM stores' : 'SELECT * FROM stores WHERE status = ?';
    const params = isSuperAdmin ? [] : ['active'];

    // Filter based on user role (mappedRole covers legacy 'staff' → store_manager)
    const userRole = userRoleEarly;
    if (userRole === 'store_manager') {
      query += ' AND id = ?';
      params.push(user.store_id);
    } else if (user.role === 'area_manager') {
      query += ' AND area_manager_id = ?';
      params.push(user.id);
    } else if (user.role === 'regional_manager') {
      query += ' AND regional_manager_id = ?';
      params.push(user.id);
    }

    query += ' ORDER BY store_code ASC';

    const [stores] = await db.execute(query, params);
    res.json({ success: true, stores });
  } catch (error) {
    console.error('Error fetching stores:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Get store by ID
 */
const getStoreById = async (req, res) => {
  try {
    await ensureStoreLinkColumns();
    const { id } = req.params;
    const [stores] = await db.execute('SELECT * FROM stores WHERE id = ?', [id]);
    
    if (stores.length === 0) {
      return res.status(404).json({ success: false, error: 'Store not found' });
    }
    
    res.json({ success: true, store: stores[0] });
  } catch (error) {
    console.error('Error fetching store:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Create new store (Super admin only)
 */
const createStore = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await ensureStoreLinkColumns();
    await connection.beginTransaction();

    const {
      store_code,
      username,
      password
    } = req.body;

    if (!store_code) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: 'Store code is required' });
    }

    // Check if store_code already exists (even in deleted stores)
    const [existingStores] = await connection.execute(
      'SELECT id FROM stores WHERE store_code = ?',
      [store_code]
    );
    
    if (existingStores.length > 0) {
      await connection.rollback();
      return res.status(400).json({ success: false, error: `Store code ${store_code} already exists` });
    }

    // Check if username already exists
    if (username) {
      const [existingUsers] = await connection.execute(
        'SELECT id FROM users WHERE username = ?',
        [username]
      );
      
      if (existingUsers.length > 0) {
        await connection.rollback();
        return res.status(400).json({ success: false, error: `Username ${username} already exists` });
      }
    }

    // Insert store (store_name will be same as store_code)
    const [result] = await connection.execute(
      `INSERT INTO stores (store_code, store_name, status, birthday_token)
       VALUES (?, ?, 'active', ?)`,
      [store_code, store_code, newBirthdayToken()]
    );

    const storeId = result.insertId;

    // If username and password provided, create a user for this store
    if (username && password) {
      const hashedPassword = await bcrypt.hash(password, 10);
      await connection.execute(
        `INSERT INTO users (username, password, role, store_id)
         VALUES (?, ?, 'store_manager', ?)`,
        [username, hashedPassword, storeId]
      );
    }

    await connection.commit();

    // Eagerly create the WhatsApp credits row (100 free credits for the month)
    try {
      await getCredits(storeId);
    } catch (creditsErr) {
      console.error('Failed to init WA credits for new store:', creditsErr.message);
    }

    const [newStore] = await db.execute('SELECT * FROM stores WHERE id = ?', [storeId]);
    
    let user = null;
    if (username && password) {
      const [users] = await db.execute('SELECT id, username, role, store_id FROM users WHERE username = ?', [username]);
      user = users[0] || null;
    }

    res.json({ success: true, store: newStore[0], user });
  } catch (error) {
    await connection.rollback();
    console.error('Error creating store:', error);
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ success: false, error: 'Store code or username already exists' });
    }
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
};

/**
 * Update store (Super admin only)
 */
const updateStore = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { username, password, ...storeUpdates } = req.body;

    await ensureStoreLinkColumns();

    const updates = [];
    const values = [];

    const allowedFields = [
      'store_code', 'store_name', 'address', 'city', 'state', 'pincode',
      'contact_person', 'contact_phone', 'contact_email', 'area_manager_id',
      'regional_manager_id', 'status',
      'zomato_link', 'swiggy_link', 'gmaps_link'
    ];

    allowedFields.forEach(field => {
      if (storeUpdates[field] !== undefined) {
        updates.push(`${field} = ?`);
        values.push(storeUpdates[field]);
      }
    });

    // Capture the current store_code before updates — the login username is
    // linked to it, and we need the OLD value to find the right user row.
    const [preStore] = await connection.execute('SELECT store_code FROM stores WHERE id = ?', [id]);
    const oldStoreCode = preStore[0]?.store_code || null;

    if (updates.length > 0) {
      values.push(id);
      await connection.execute(`UPDATE stores SET ${updates.join(', ')} WHERE id = ?`, values);
    }

    // Update user credentials if provided.
    // The store's login user is the one whose username matches the OLD
    // store_code — not simply the oldest user (which may be 'admin'/'demo').
    // Skip entirely when the username didn't actually change.
    const usernameChanged = username && username !== oldStoreCode;
    if (usernameChanged || password) {
      const [store] = await connection.execute('SELECT * FROM stores WHERE id = ?', [id]);
      if (store.length === 0) {
        await connection.rollback();
        return res.status(404).json({ success: false, error: 'Store not found' });
      }

      const userUpdates = [];
      const userValues = [];

      if (usernameChanged) {
        userUpdates.push('username = ?');
        userValues.push(username);
      }
      if (password) {
        const hashedPassword = await bcrypt.hash(password, 10);
        userUpdates.push('password = ?');
        userValues.push(hashedPassword);
      }

      if (userUpdates.length > 0) {
        // Target the store's login user (username = old store_code)
        const [result] = await connection.execute(
          `UPDATE users SET ${userUpdates.join(', ')} WHERE store_id = ? AND username = ?`,
          [...userValues, store[0].id, oldStoreCode]
        );
        // Fallback for stores whose login username doesn't match store_code
        if (result.affectedRows === 0) {
          await connection.execute(
            `UPDATE users SET ${userUpdates.join(', ')} WHERE store_id = ? ORDER BY id ASC LIMIT 1`,
            [...userValues, store[0].id]
          );
        }
      }
    }

    await connection.commit();

    // If status changed, drop the cached lookup so the switch applies now
    if (storeUpdates.status !== undefined) invalidateStore(id);

    const [updatedStore] = await db.execute('SELECT * FROM stores WHERE id = ?', [id]);
    res.json({ success: true, store: updatedStore[0] });
  } catch (error) {
    await connection.rollback();
    console.error('Error updating store:', error);
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        error: 'That username or store code is already taken by another account. Store Id and login username are linked — pick a unique Store Id.'
      });
    }
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
};

/**
 * Delete store (Super admin only)
 */
const deleteStore = async (req, res) => {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    
    // Check if store exists
    const [store] = await connection.execute('SELECT * FROM stores WHERE id = ?', [id]);
    if (store.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, error: 'Store not found' });
    }

    // Fully delete the store, its login and ALL of its data so the
    // Store ID / code is free to reuse. Caller confirms via warning dialog.
    await purgeStoreData(connection, id, store[0].store_code);
    await connection.execute('DELETE FROM stores WHERE id = ?', [id]);

    await connection.commit();
    res.json({ success: true, message: 'Store deactivated and user deleted successfully' });
  } catch (error) {
    await connection.rollback();
    console.error('Error deleting store:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    connection.release();
  }
};

/**
 * Get WhatsApp message credits for a store
 */
const getStoreCredits = async (req, res) => {
  try {
    const credits = await getCredits(parseInt(req.params.id, 10));
    res.json({ success: true, credits });
  } catch (error) {
    console.error('Error fetching store credits:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Add WhatsApp message credits to a store (top-up)
 */
const addStoreCredits = async (req, res) => {
  try {
    const storeId = parseInt(req.params.id, 10);
    const amount = parseInt(req.body?.amount, 10);
    const result = await addCredits(storeId, amount);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    const credits = await getCredits(storeId);
    res.json({ success: true, added: result.added, credits });
  } catch (error) {
    console.error('Error adding store credits:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Get users for a store
 */
const getStoreUsers = async (req, res) => {
  try {
    const { storeId } = req.params;
    const [users] = await db.execute(
      'SELECT id, username, role, store_id, created_at FROM users WHERE store_id = ?',
      [storeId]
    );
    res.json({ success: true, users });
  } catch (error) {
    console.error('Error fetching store users:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

/**
 * Assign user to store
 */
const assignUserToStore = async (req, res) => {
  try {
    const { userId, storeId } = req.body;

    if (!userId || !storeId) {
      return res.status(400).json({ success: false, error: 'User ID and Store ID are required' });
    }

    await db.execute('UPDATE users SET store_id = ? WHERE id = ?', [storeId, userId]);
    res.json({ success: true, message: 'User assigned to store successfully' });
  } catch (error) {
    console.error('Error assigning user to store:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = {
  getAllStores,
  getStoreById,
  createStore,
  updateStore,
  deleteStore,
  getStoreUsers,
  assignUserToStore,
  getStoreCredits,
  addStoreCredits
};
