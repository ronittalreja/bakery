// 002 - users and stores tables + seed data.
// Replicates the previous boot-block behaviour for the control-plane
// tables, including the users.role enum expansion for legacy installs.

async function ensureColumn(db, table, column, type) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (!rows[0].cnt) {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    console.log(`[migrations] added column ${table}.${column}`);
  }
}

async function up(db) {
  // ---- stores ----
  await db.execute(`
    CREATE TABLE IF NOT EXISTS stores (
      id INT NOT NULL AUTO_INCREMENT,
      store_code VARCHAR(50) NOT NULL,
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
      status ENUM('active','inactive') DEFAULT 'active',
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_stores_code (store_code),
      KEY idx_stores_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // ---- users ----
  await db.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id INT NOT NULL AUTO_INCREMENT,
      username VARCHAR(100) NOT NULL,
      password VARCHAR(255) NOT NULL,
      role ENUM('store_manager','area_manager','regional_manager','super_admin') NOT NULL DEFAULT 'store_manager',
      store_id INT NULL DEFAULT NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_users_username (username),
      KEY idx_users_store (store_id),
      KEY idx_users_role (role)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureColumn(db, 'users', 'store_id', 'INT NULL');
  await ensureColumn(db, 'users', 'role', `ENUM('store_manager','area_manager','regional_manager','super_admin') NOT NULL DEFAULT 'store_manager'`);

  // Legacy enum migration: old installs may have ENUM('staff','admin',...)
  try {
    const [columns] = await db.execute(`SHOW COLUMNS FROM users LIKE 'role'`);
    if (columns.length > 0) {
      const currentType = columns[0].Type || '';
      if (!currentType.includes('store_manager')) {
        await db.execute(
          `ALTER TABLE users MODIFY COLUMN role ENUM('staff','admin','store_manager','area_manager','regional_manager','super_admin') DEFAULT 'store_manager'`
        );
        await db.execute(`UPDATE users SET role = 'store_manager' WHERE role IN ('staff', 'admin')`);
        await db.execute(
          `ALTER TABLE users MODIFY COLUMN role ENUM('store_manager','area_manager','regional_manager','super_admin') DEFAULT 'store_manager'`
        );
        console.log('[migrations] migrated users.role enum to new roles');
      }
    }
  } catch (e) {
    console.warn('[migrations] users.role enum check warning:', e.message);
  }

  // Backfill store_id for legacy single-store users (existing behaviour)
  try {
    await db.execute(`UPDATE users SET store_id = 1 WHERE store_id IS NULL`);
  } catch (e) {
    console.warn('[migrations] users.store_id backfill warning:', e.message);
  }

  // Seed the initial store (never overwrites an existing store_name)
  try {
    await db.execute(`
      INSERT INTO stores (store_code, store_name, city, status)
      VALUES ('R3309', 'R3309 Bakery', 'Mumbai', 'active')
      ON DUPLICATE KEY UPDATE id = id
    `);
  } catch (e) {
    console.warn('[migrations] initial store seed warning:', e.message);
  }

  console.log('[migrations] 002_users_stores complete');
}

module.exports = { name: 'users_stores', up };
