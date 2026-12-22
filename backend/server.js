// File: backend/server.js
require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');
const morgan = require('morgan');
const db = require('./config/database');
const { creditNoteUpload } = require('./utils/cloudinary');
const { getJwtSecret } = require('./utils/jwtSecret');
const birthdayRoutes = require("./routes/birthdayRoutes");

dotenv.config();

const app = express();

// Middleware
const allowedOrigins = [
  'http://localhost:3000',
  'https://mongenie.vercel.app',
  process.env.FRONTEND_URL // Allow custom frontend URL
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, Postman, etc.)
    if (!origin) return callback(null, true);

    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));
app.use(helmet());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Minimal request log: method + path (query string stripped — it can carry
// tokens) + status + duration. Health checks are skipped to reduce noise.
app.use(morgan(
  (tokens, req, res) => {
    const path = (req.originalUrl || req.url || '').split('?')[0];
    return `${req.method} ${path} ${res.statusCode} ${tokens['response-time'](req, res)} ms`;
  },
  { skip: (req) => req.path === '/health' }
));

// Sessions reset daily at midnight IST — reject tokens issued on a
// previous IST calendar day even if the JWT exp hasn't been reached.
const istDayKey = (d) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

// Auth middleware
const authMiddleware = (roles = []) => async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) {
    console.error('No token provided:', req.method, req.path);
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    const decoded = jwt.verify(token, getJwtSecret());

    if (
      decoded.iat &&
      istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())
    ) {
      return res.status(401).json({ error: 'Session expired', sessionExpired: true });
    }

    // Map old roles to new multi-tenant roles
    const roleMapping = {
      'staff': 'store_manager',
      'admin': 'super_admin'
    };
    const mappedRole = roleMapping[decoded.role] || decoded.role;
    
    // If store_id is missing from token, fetch it from database
    if (!decoded.store_id && decoded.id) {
      try {
        const [users] = await db.execute('SELECT store_id FROM users WHERE id = ?', [decoded.id]);
        if (users.length > 0) {
          decoded.store_id = users[0].store_id;
        }
      } catch (err) {
        console.error('Error fetching store_id from database:', err);
      }
    }
    
    // Check if user has required role (or is super_admin)
    if (roles.length && !roles.includes(mappedRole) && !roles.includes(decoded.role) && mappedRole !== 'super_admin') {
      console.error('Forbidden: Invalid role:', decoded.role, '(mapped:', mappedRole, ')', req.method, req.path);
      return res.status(403).json({ error: 'Forbidden: Invalid role' });
    }
    
    req.user = { ...decoded, mappedRole };
    next();
  } catch (error) {
    console.error('Auth middleware error:', error.message, req.method, req.path);
    res.status(401).json({ error: 'Invalid token' });
  }
};

// Rate limiting — brute-force protection on credential endpoints.
// Login: 10 attempts per 15 min per IP. Public birthday form: 30 per 15 min.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many login attempts — try again in 15 minutes" },
});
const publicFormLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: "Too many submissions — try again later" },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/birthdays/register', publicFormLimiter);

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/stores', authMiddleware(), require('./routes/stores'));
app.use('/api/invoices', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/invoices'));
app.use('/api/credit-notes', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/creditNotes'));
app.use('/api/stock', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/stock'));
app.use('/api/sales', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/sales'));
app.use('/api/add-sales', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/add-sales'));
app.use('/api/returns', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/returns'));
app.use('/api/decorations', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/decorations'));
app.use('/api/expenses', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/expenses'));
app.use('/api/reports', authMiddleware(['super_admin']), require('./routes/reports'));
app.use('/api/ros-receipts', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/rosReceipts'));
app.use('/api/insights', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/insights'));
app.use('/api/taxation', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/taxation'));
app.use('/api/extra-products', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/extraProducts'));
app.use('/api/tomorrow-ai/products', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIProducts'));
app.use('/api/tomorrow-ai', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAI'));
app.use('/api/tomorrow-ai/features', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIFeatures'));
app.use('/api/tomorrow-ai/model', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIModel'));
app.use('/api/tomorrow-ai/events', authMiddleware(['super_admin', 'store_manager', 'staff']), require('./routes/tomorrowAIEvents'));
app.use('/api/products', authMiddleware(['store_manager', 'staff', 'super_admin']), require('./routes/products'));
app.use('/api/analytics', authMiddleware(['super_admin', 'store_manager']), require('./routes/analytics'));
app.use("/api/birthdays", birthdayRoutes);
app.use('/api/store-setup', require('./routes/storeSetup'));

// Resume any store-setup imports interrupted by a restart/deploy
setImmediate(() => require('./jobs/storeSetupWorker').resumeActiveSetups());
// Daily sync job - runs automatically
// Uncomment to enable automatic daily sync
// const { dailySyncJob } = require('./jobs/dailySyncJob');
// setInterval(dailySyncJob, 24 * 60 * 60 * 1000); // Run every 24 hours
// dailySyncJob(); // Run once on startup

// Fixed events roll-forward - every Oct 31 creates next year's fixed event dates
require('./jobs/rollForwardFixedEvents').start();

// Birthday/anniversary WhatsApp reminders - daily 09:00 IST
require('./jobs/birthdayReminderJob').start();

// Events AI auto-sync - daily 23:55 IST (today) + 00:30 IST (yesterday), all stores
require('./jobs/tomorrowAISyncJob').start();

// Migration endpoint
app.post('/api/migrate', authMiddleware(['super_admin']), async (req, res) => {
  try {
    console.log('🚀 Starting complete database migration...');
    
    const mysql = require('mysql2/promise');
    let connection;
    
    // Create connection
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      ssl: process.env.NODE_ENV === 'production' ? {
        rejectUnauthorized: false
      } : false
    });

    console.log('✅ Connected to database');

    // Create users table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(50) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        role ENUM('staff', 'admin') DEFAULT 'staff',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created users table');

    // Insert default users (password is 'admin123', 'staff123', and 'demo123' hashed)
    await connection.execute(`
      INSERT INTO users (username, password, role) VALUES 
      ('admin', '$2a$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'admin'),
      ('R3309', '$2a$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'staff'),
      ('demo', '$2a$10$t8.p/6qXM0Vfa8FHOT6kNenLFU15RJ1IQYyjZ7qBr.ChR774v/UnC', 'staff')
      ON DUPLICATE KEY UPDATE 
      password = VALUES(password),
      role = VALUES(role)
    `);
    console.log('✅ Inserted default users');

    // Create stores table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS stores (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_code VARCHAR(50) UNIQUE NOT NULL,
        store_name VARCHAR(255) NOT NULL,
        address TEXT,
        city VARCHAR(100),
        state VARCHAR(100),
        pincode VARCHAR(10),
        contact_person VARCHAR(255),
        contact_phone VARCHAR(20),
        contact_email VARCHAR(255),
        area_manager_id INT,
        regional_manager_id INT,
        status ENUM('active', 'inactive') DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_store_code (store_code),
        INDEX idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✅ Created stores table');

    // Insert initial store (never overwrite an existing store_name)
    await connection.execute(`
      INSERT INTO stores (store_code, store_name, city, status)
      VALUES ('R3309', 'R3309 Bakery', 'Mumbai', 'active')
      ON DUPLICATE KEY UPDATE id = id
    `);
    console.log('✅ Inserted initial store');

    // Add store_id column to users if not exists
    try {
      await connection.execute(`ALTER TABLE users ADD COLUMN store_id INT NULL AFTER id`);
      await connection.execute(`ALTER TABLE users ADD INDEX idx_store_id (store_id)`);
      console.log('✅ Added store_id column to users table');
    } catch (err) {
      if (err.code === 'ER_DUP_FIELDNAME') {
        console.log('✅ store_id column already exists in users table');
      }
    }

    // Add role column to users if not exists
    try {
      await connection.execute(`ALTER TABLE users ADD COLUMN role ENUM('store_manager', 'area_manager', 'regional_manager', 'super_admin') DEFAULT 'store_manager' AFTER username`);
      await connection.execute(`ALTER TABLE users ADD INDEX idx_role (role)`);
      console.log('✅ Added role column to users table');
    } catch (err) {
      if (err.code === 'ER_DUP_FIELDNAME') {
        console.log('✅ role column already exists in users table');
      }
    }

    // Update existing users with store_id
    await connection.execute(`UPDATE users SET store_id = 1 WHERE store_id IS NULL`);
    console.log('✅ Updated existing users with store_id');

    // Create products table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        item_code VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        hsn_code VARCHAR(20) DEFAULT '19059010',
        description TEXT,
        category VARCHAR(100),
        invoice_price DECIMAL(10,2) NOT NULL,
        sale_price DECIMAL(10,2) NOT NULL,
        grm_value DECIMAL(10,2) DEFAULT 0,
        image_url VARCHAR(255),
        is_active BOOLEAN DEFAULT 1,
        shelf_life_days INT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created products table');

    // Create stock_batches table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS stock_batches (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        quantity INT NOT NULL,
        expiry_date DATE,
        invoice_date DATE NOT NULL,
        invoice_reference VARCHAR(255),
        invoice_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        sale_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
      )
    `);
    console.log('✅ Created stock_batches table');

    // Create sales table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS sales (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sale_date DATETIME NOT NULL,
        total_amount DECIMAL(10,2) NOT NULL,
        payment_type VARCHAR(50) NOT NULL,
        staff_id INT DEFAULT 0,
        product_mrp_total DECIMAL(10,2) DEFAULT 0,
        decoration_mrp_total DECIMAL(10,2) DEFAULT 0,
        product_cost_total DECIMAL(10,2) DEFAULT 0,
        decoration_cost_total DECIMAL(10,2) DEFAULT 0,
        total_cost DECIMAL(10,2) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created sales table');

    // Create sale_items table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS sale_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sale_id INT NOT NULL,
        product_id VARCHAR(50) NOT NULL,
        batch_id INT,
        quantity INT NOT NULL,
        unit_price DECIMAL(10,2) NOT NULL,
        total_price DECIMAL(10,2) NOT NULL,
        name VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
      )
    `);
    console.log('✅ Created sale_items table');

    // Create returns table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS returns (
        id INT AUTO_INCREMENT PRIMARY KEY,
        return_date DATE NOT NULL,
        type ENUM('GRM', 'GVN') NOT NULL,
        product_id INT NOT NULL,
        batch_id INT,
        quantity INT NOT NULL,
        invoice_price DECIMAL(10,2) NOT NULL,
        loss_amount DECIMAL(10,2) DEFAULT 0,
        staff_id INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
      )
    `);
    console.log('✅ Created returns table');

    // Create decorations table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS decorations (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sku VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        category VARCHAR(100) NOT NULL,
        cost DECIMAL(10,2) NOT NULL DEFAULT 0,
        sale_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        stock_quantity INT NOT NULL DEFAULT 0,
        image_url VARCHAR(255) NULL,
        description TEXT NULL,
        is_active BOOLEAN NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created decorations table');

    // Create expenses table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS expenses (
        id INT AUTO_INCREMENT PRIMARY KEY,
        expense_date DATE NOT NULL,
        category VARCHAR(100) NOT NULL,
        description TEXT NOT NULL,
        amount DECIMAL(10,2) NOT NULL,
        staff_id INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created expenses table');

    // Create invoices table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS invoices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        invoice_number VARCHAR(50) UNIQUE NOT NULL,
        customer_name VARCHAR(255) NOT NULL,
        customer_email VARCHAR(255) NULL,
        customer_phone VARCHAR(20) NULL,
        total_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        status ENUM('pending', 'cleared') NOT NULL DEFAULT 'pending',
        notes TEXT NULL,
        created_by INT NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created invoices table');

    // Create invoice_items table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS invoice_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        invoice_id INT NOT NULL,
        product_name VARCHAR(255) NOT NULL,
        product_code VARCHAR(50) NULL,
        quantity INT NOT NULL DEFAULT 1,
        unit_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        total_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        description TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
      )
    `);
    console.log('✅ Created invoice_items table');

    // Create credit_notes table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS credit_notes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        credit_note_number VARCHAR(50) NOT NULL,
        date DATE NOT NULL,
        return_date DATE,
        receiver_name VARCHAR(255) NOT NULL,
        receiver_gstin VARCHAR(50),
        reason TEXT NOT NULL,
        total_items INT DEFAULT 0,
        gross_value DECIMAL(10,2) DEFAULT 0,
        net_value DECIMAL(10,2) DEFAULT 0,
        file_name VARCHAR(255),
        original_name VARCHAR(255),
        cloudinary_url VARCHAR(500) NULL,
        cloudinary_public_id VARCHAR(255) NULL,
        items JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY unique_credit_note_date (credit_note_number, date)
      )
    `);
    console.log('✅ Created credit_notes table');

    // Create ros_receipts table
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS ros_receipts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        receipt_number VARCHAR(50) UNIQUE NOT NULL,
        receipt_date DATE NOT NULL,
        received_from VARCHAR(255) NOT NULL,
        total_amount DECIMAL(10,2) NOT NULL,
        payment_method VARCHAR(100) NOT NULL,
        bills JSON,
        file_name VARCHAR(255),
        original_name VARCHAR(255),
        cloudinary_url VARCHAR(500) NULL,
        cloudinary_public_id VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Created ros_receipts table');

    await connection.end();
    
    res.json({ 
      success: true, 
      message: 'Complete migration completed successfully! All 12 tables created.',
      tables: [
        'users', 'products', 'stock_batches', 'sales', 'sale_items', 'returns',
        'decorations', 'expenses', 'invoices', 'invoice_items', 'credit_notes', 'ros_receipts'
      ]
    });
    
  } catch (error) {
    console.error('❌ Migration failed:', error.message);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});
app.post('/api/fix-passwords', authMiddleware(['super_admin']), async (req, res) => {
  try {
    console.log('🔧 Fixing user passwords...');
    
    const mysql = require('mysql2/promise');
    const bcrypt = require('bcryptjs');
    let connection;
    
    // Create connection
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      ssl: process.env.NODE_ENV === 'production' ? {
        rejectUnauthorized: false
      } : false
    });

    console.log('✅ Connected to database');

    // Hash the correct passwords
    const adminPassword = await bcrypt.hash('admin123', 10);
    const staffPassword = await bcrypt.hash('123456', 10);

    // Update admin password
    await connection.execute(
      'UPDATE users SET password = ? WHERE username = ?',
      [adminPassword, 'admin']
    );
    console.log('✅ Updated admin password');

    // Update staff password
    await connection.execute(
      'UPDATE users SET password = ? WHERE username = ?',
      [staffPassword, 'R3309']
    );
    console.log('✅ Updated staff password');

    await connection.end();
    
    res.json({ 
      success: true, 
      message: 'Passwords fixed successfully!',
      credentials: {
        admin: 'admin / admin123',
        staff: 'R3309 / 123456'
      }
    });
    
  } catch (error) {
    console.error('❌ Password fix failed:', error.message);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Error handling
app.use((err, req, res, next) => {
  console.error('Error details:', err.stack, 'Request:', req.method, req.path);
  res.status(500).json({ error: 'Something went wrong!' });
});

// 404 handler
app.use('*', (req, res) => {
  console.error('404 Not Found:', req.method, req.path);
  res.status(404).json({ error: 'Endpoint not found' });
});
app.disable('etag'); // Disable ETag globally
const PORT = process.env.PORT || 5000;

async function ensureColumn(table, column, type) {
  try {
    const [rows] = await db.execute(
      `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column]
    );
    if (!rows[0].cnt) {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      console.log(`Added missing column ${column} to ${table}`);
    }
  } catch (e) {
    console.warn(`ensureColumn error for ${table}.${column}:`, e.message);
  }
}

(async () => {
  // Minimal migration: add new product fields if missing
  await ensureColumn('products', 'category', 'VARCHAR(50) NULL');
  await ensureColumn('products', 'shelf_life_days', 'INT NULL');
  await ensureColumn('products', 'image_url', 'VARCHAR(255) NULL');

  // Ensure sales.sale_date stores time (DATETIME)
  try {
    const [rows] = await db.execute(
      `SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales' AND COLUMN_NAME = 'sale_date'`
    );
    const type = (rows[0]?.DATA_TYPE || '').toLowerCase();
    if (type && type !== 'datetime' && type !== 'timestamp') {
      await db.execute(`ALTER TABLE sales MODIFY COLUMN sale_date DATETIME NOT NULL`);
      console.log('Modified sales.sale_date to DATETIME');
    }
  } catch (e) {
    console.warn('ensure DATETIME for sales.sale_date warning:', e.message);
  }

  // Create decorations table if it doesn't exist
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS decorations (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sku VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        category VARCHAR(100) NOT NULL,
        cost DECIMAL(10,2) NOT NULL DEFAULT 0,
        sale_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        stock_quantity INT NOT NULL DEFAULT 0,
        image_url VARCHAR(255) NULL,
        description TEXT NULL,
        is_active BOOLEAN NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('Decorations table ensured');
  } catch (e) {
    console.warn('Decorations table creation warning:', e.message);
  }

  // Create invoices table if it doesn't exist
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS invoices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        invoice_number VARCHAR(50) UNIQUE NOT NULL,
        customer_name VARCHAR(255) NOT NULL,
        customer_email VARCHAR(255) NULL,
        customer_phone VARCHAR(20) NULL,
        total_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        tax_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        status ENUM('pending', 'cleared') NOT NULL DEFAULT 'pending',
        notes TEXT NULL,
        created_by INT NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('Invoices table ensured');
  } catch (e) {
    console.warn('Invoices table creation warning:', e.message);
  }

  // Create invoice_items table if it doesn't exist
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS invoice_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        invoice_id INT NOT NULL,
        product_name VARCHAR(255) NOT NULL,
        product_code VARCHAR(50) NULL,
        quantity INT NOT NULL DEFAULT 1,
        unit_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        total_price DECIMAL(10,2) NOT NULL DEFAULT 0,
        description TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
      )
    `);
    console.log('Invoice items table ensured');
  } catch (e) {
    console.warn('Invoice items table creation warning:', e.message);
  }

  // Create credit_notes table if it doesn't exist
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS credit_notes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        credit_note_number VARCHAR(50) UNIQUE NOT NULL,
        customer_name VARCHAR(255) NOT NULL,
        customer_email VARCHAR(255) NULL,
        customer_phone VARCHAR(20) NULL,
        amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        reason TEXT NOT NULL,
        status ENUM('active', 'used', 'cancelled') NOT NULL DEFAULT 'active',
        notes TEXT NULL,
        created_by INT NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
    console.log('Credit notes table ensured');
  } catch (e) {
    console.warn('Credit notes table creation warning:', e.message);
  }

  // Create stores table if it doesn't exist
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS stores (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_code VARCHAR(50) UNIQUE NOT NULL,
        store_name VARCHAR(255) NOT NULL,
        address TEXT,
        city VARCHAR(100),
        state VARCHAR(100),
        pincode VARCHAR(10),
        contact_person VARCHAR(255),
        contact_phone VARCHAR(20),
        contact_email VARCHAR(255),
        area_manager_id INT,
        regional_manager_id INT,
        status ENUM('active', 'inactive') DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_store_code (store_code),
        INDEX idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('Stores table ensured');
  } catch (e) {
    console.warn('Stores table creation warning:', e.message);
  }

  // Add status column to stores if not exists
  try {
    await db.execute(`ALTER TABLE stores ADD COLUMN status ENUM('active', 'inactive') DEFAULT 'active'`);
    console.log('status column added to stores table');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      console.log('status column already exists in stores table');
    } else {
      console.warn('status column addition warning:', e.message);
    }
  }

  // Insert initial store (never overwrite an existing store_name)
  try {
    await db.execute(`
      INSERT INTO stores (store_code, store_name, city, status)
      VALUES ('R3309', 'R3309 Bakery', 'Mumbai', 'active')
      ON DUPLICATE KEY UPDATE id = id
    `);
    console.log('Initial store ensured');
  } catch (e) {
    console.warn('Initial store insertion warning:', e.message);
  }

  // Add store_id column to users if not exists
  try {
    await db.execute(`ALTER TABLE users ADD COLUMN store_id INT NULL AFTER id`);
    await db.execute(`ALTER TABLE users ADD INDEX idx_store_id (store_id)`);
    console.log('store_id column added to users table');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      console.log('store_id column already exists in users table');
    } else {
      console.warn('store_id column addition warning:', e.message);
    }
  }

  // Add role column to users if not exists
  try {
    await db.execute(`ALTER TABLE users ADD COLUMN role ENUM('store_manager', 'area_manager', 'regional_manager', 'super_admin') DEFAULT 'store_manager' AFTER username`);
    await db.execute(`ALTER TABLE users ADD INDEX idx_role (role)`);
    console.log('role column added to users table');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      console.log('role column already exists in users table');
      // Check if enum needs to be updated
      try {
        const [columns] = await db.execute(`SHOW COLUMNS FROM users LIKE 'role'`);
        if (columns.length > 0) {
          const currentType = columns[0].Type;
          if (!currentType.includes('store_manager')) {
            console.log('Updating role column enum to support new roles...');
            // Expand enum to include both old and new values
            await db.execute(
              `ALTER TABLE users MODIFY COLUMN role ENUM('staff','admin','store_manager','area_manager','regional_manager','super_admin') DEFAULT 'store_manager'`
            );
            // Update existing users to new roles
            await db.execute(`UPDATE users SET role = 'store_manager' WHERE role IN ('staff', 'admin')`);
            // Shrink enum to only new values
            await db.execute(
              `ALTER TABLE users MODIFY COLUMN role ENUM('store_manager','area_manager','regional_manager','super_admin') DEFAULT 'store_manager'`
            );
            console.log('role column enum updated successfully');
          }
        }
      } catch (enumError) {
        console.warn('role column enum update warning:', enumError.message);
      }
    } else {
      console.warn('role column addition warning:', e.message);
    }
  }

  // Update existing users with store_id
  try {
    await db.execute(`UPDATE users SET store_id = 1 WHERE store_id IS NULL`);
    console.log('Updated existing users with store_id');
  } catch (e) {
    console.warn('Update users with store_id warning:', e.message);
  }

  // Taxation schema (products.gst_rate, sale_items.gst_rate, product_gst_history,
  // invoice_items tax cols, invoices.tax_summary) — idempotent, additive only.
  try {
    await require('./utils/ensureTaxSchema').ensureTaxSchema();
  } catch (e) {
    console.warn('ensureTaxSchema warning:', e.message);
  }

  // Extra Products schema (extra_products, extra_product_stock, extra_sales,
  // extra_sale_items) — idempotent, additive only.
  try {
    await require('./utils/ensureExtraSchema').ensureExtraSchema();
  } catch (e) {
    console.warn('ensureExtraSchema warning:', e.message);
  }

  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
})();