// Store Controller
// Manages store CRUD operations and user assignments

const db = require('../config/database');
const bcrypt = require('bcrypt');

/**
 * Get all stores
 * - Super admins see all stores
 * - Area/Regional managers see their assigned stores
 * - Store managers see only their store
 */
const getAllStores = async (req, res) => {
  try {
    const user = req.user;
    
    // If no user (unauthenticated), return only active stores
    if (!user) {
      const connection = await db.getConnection();
      const [rows] = await connection.query('SELECT * FROM stores WHERE status = ?', ['active']);
      connection.release();
      return res.json(rows);
    }
    
    // Try with status filter first, fall back to simple query
    let query = 'SELECT * FROM stores WHERE status = ?';
    const params = ['active'];

    // Filter based on user role
    if (user.role === 'store_manager') {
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
      `INSERT INTO stores (store_code, store_name, status)
       VALUES (?, ?, 'active')`,
      [store_code, store_code]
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
    
    const updates = [];
    const values = [];

    const allowedFields = [
      'store_code', 'store_name', 'address', 'city', 'state', 'pincode',
      'contact_person', 'contact_phone', 'contact_email', 'area_manager_id',
      'regional_manager_id', 'status'
    ];

    allowedFields.forEach(field => {
      if (storeUpdates[field] !== undefined) {
        updates.push(`${field} = ?`);
        values.push(storeUpdates[field]);
      }
    });

    if (updates.length > 0) {
      values.push(id);
      await connection.execute(`UPDATE stores SET ${updates.join(', ')} WHERE id = ?`, values);
    }

    // Update user credentials if provided
    if (username || password) {
      const [store] = await connection.execute('SELECT * FROM stores WHERE id = ?', [id]);
      if (store.length === 0) {
        await connection.rollback();
        return res.status(404).json({ success: false, error: 'Store not found' });
      }

      const userUpdates = [];
      const userValues = [];

      if (username) {
        userUpdates.push('username = ?');
        userValues.push(username);
      }
      if (password) {
        const hashedPassword = await bcrypt.hash(password, 10);
        userUpdates.push('password = ?');
        userValues.push(hashedPassword);
      }

      if (userUpdates.length > 0) {
        // Update the store's primary login (oldest store_manager user of this store)
        userValues.push(store[0].id);
        await connection.execute(
          `UPDATE users SET ${userUpdates.join(', ')} WHERE store_id = ? ORDER BY id ASC LIMIT 1`,
          userValues
        );
      }
    }

    await connection.commit();

    const [updatedStore] = await db.execute('SELECT * FROM stores WHERE id = ?', [id]);
    res.json({ success: true, store: updatedStore[0] });
  } catch (error) {
    await connection.rollback();
    console.error('Error updating store:', error);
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

    // Check if store has any transactional data - block delete to avoid orphans
    const dataChecks = [
      ['credit_notes', 'credit notes'],
      ['invoices', 'invoices'],
      ['sales', 'sales'],
      ['returns', 'returns'],
      ['stock_batches', 'stock batches']
    ];
    for (const [table, label] of dataChecks) {
      const [rows] = await connection.execute(`SELECT COUNT(*) as count FROM ${table} WHERE store_id = ?`, [id]);
      if (rows[0].count > 0) {
        await connection.rollback();
        return res.status(400).json({ success: false, error: `Cannot delete store: it has existing ${label}. Remove the data first or deactivate the store instead.` });
      }
    }

    // Delete associated user
    await connection.execute('DELETE FROM users WHERE store_id = ?', [id]);

    // Delete the store completely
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
  assignUserToStore
};
