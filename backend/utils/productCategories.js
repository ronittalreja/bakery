const db = require('../config/database');

// Product categories are first-class rows so they can carry an item-code
// prefix (auto-assign on product create/invoice sync) and an is_expense flag
// (products in the category surface as auto-expenses on the expenses page).
// products.category stores the category `slug` (snake_case).

let ensured = false;
let codeCache = { rows: [], ts: 0 };
const CODE_CACHE_TTL = 60 * 1000;

const slugify = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

const labelize = (slug) =>
  String(slug || '')
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

async function ensureTable() {
  if (ensured) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS product_categories (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) NOT NULL UNIQUE,
    code VARCHAR(50) NULL,
    is_expense TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_product_categories_code (code)
  )`);

  // Seed: every category already in use on products becomes a row, plus the
  // built-in set so the dropdown is complete even before products exist.
  const builtins = ['cakes', 'pastries', 'savouries', 'breads', 'packing_material', 'cookies', 'assorted_cakes', 'others'];
  for (const slug of builtins) {
    await db.execute(
      'INSERT IGNORE INTO product_categories (name, slug) VALUES (?, ?)',
      [labelize(slug), slug]
    );
  }
  const [used] = await db.execute(
    "SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND category != ''"
  );
  for (const r of used) {
    const slug = slugify(r.category);
    if (!slug) continue;
    await db.execute(
      'INSERT IGNORE INTO product_categories (name, slug) VALUES (?, ?)',
      [labelize(slug), slug]
    );
  }
  // "Other Expenses" — products in this category appear as auto-expenses
  await db.execute(
    'INSERT INTO product_categories (name, slug, is_expense) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE is_expense = 1',
    ['Other Expenses', 'other_expenses']
  );
  ensured = true;
  invalidateCodeCache();
}

function invalidateCodeCache() {
  codeCache = { rows: [], ts: 0 };
}

async function listCategories() {
  await ensureTable();
  const [rows] = await db.execute('SELECT * FROM product_categories ORDER BY name');
  return rows;
}

async function findBySlug(slug) {
  await ensureTable();
  const [rows] = await db.execute('SELECT * FROM product_categories WHERE slug = ?', [slug]);
  return rows[0] || null;
}

// Categories with an item-code prefix, longest first so "PKG" beats "PK".
async function codedCategories() {
  await ensureTable();
  if (Date.now() - codeCache.ts < CODE_CACHE_TTL && codeCache.ts > 0) {
    return codeCache.rows;
  }
  const [rows] = await db.execute(
    'SELECT slug, name, code FROM product_categories WHERE code IS NOT NULL AND code != \'\' ORDER BY LENGTH(code) DESC'
  );
  codeCache = { rows, ts: Date.now() };
  return rows;
}

// Match an item code against category prefixes (case-insensitive prefix).
async function matchCategoryByItemCode(itemCode) {
  if (!itemCode || typeof itemCode !== 'string') return null;
  const upper = itemCode.trim().toUpperCase();
  const rows = await codedCategories();
  for (const r of rows) {
    if (upper.startsWith(String(r.code).trim().toUpperCase())) {
      return r.slug;
    }
  }
  return null;
}

async function createCategory({ name, code, isExpense }) {
  await ensureTable();
  const trimmedName = String(name || '').trim();
  const slug = slugify(trimmedName);
  if (!slug) throw new Error('Category name is required');
  const trimmedCode = code ? String(code).trim().toUpperCase() : null;

  const [existing] = await db.execute('SELECT id FROM product_categories WHERE slug = ?', [slug]);
  if (existing.length) throw new Error('A category with this name already exists');
  if (trimmedCode) {
    const [codeClash] = await db.execute('SELECT id FROM product_categories WHERE code = ?', [trimmedCode]);
    if (codeClash.length) throw new Error('This category code is already used by another category');
  }

  const [result] = await db.execute(
    'INSERT INTO product_categories (name, slug, code, is_expense) VALUES (?, ?, ?, ?)',
    [trimmedName, slug, trimmedCode, isExpense ? 1 : 0]
  );

  // Retro-apply the prefix to existing products that have no real category yet
  let reassigned = 0;
  if (trimmedCode) {
    const like = trimmedCode.replace(/([%_\\])/g, '\\$1') + '%';
    const [upd] = await db.execute(
      `UPDATE products SET category = ?
       WHERE UPPER(item_code) LIKE ? ESCAPE '\\\\'
         AND (category IS NULL OR category = '' OR category = 'uncategorized')`,
      [slug, like]
    );
    reassigned = upd.affectedRows || 0;
  }

  invalidateCodeCache();
  const [rows] = await db.execute('SELECT * FROM product_categories WHERE id = ?', [result.insertId]);
  return { category: rows[0], reassigned };
}

async function updateCategory(id, { name, code, isExpense }) {
  await ensureTable();
  const [rows] = await db.execute('SELECT * FROM product_categories WHERE id = ?', [id]);
  const cat = rows[0];
  if (!cat) return null;

  const newName = name !== undefined ? String(name).trim() : cat.name;
  const newSlug = slugify(newName);
  if (!newSlug) throw new Error('Category name is required');
  const newCode = code !== undefined ? (code ? String(code).trim().toUpperCase() : null) : cat.code;
  const newIsExpense = isExpense !== undefined ? (isExpense ? 1 : 0) : cat.is_expense;

  if (newSlug !== cat.slug) {
    const [clash] = await db.execute('SELECT id FROM product_categories WHERE slug = ? AND id != ?', [newSlug, id]);
    if (clash.length) throw new Error('A category with this name already exists');
  }
  if (newCode) {
    const [clash] = await db.execute('SELECT id FROM product_categories WHERE code = ? AND id != ?', [newCode, id]);
    if (clash.length) throw new Error('This category code is already used by another category');
  }

  await db.execute(
    'UPDATE product_categories SET name = ?, slug = ?, code = ?, is_expense = ? WHERE id = ?',
    [newName, newSlug, newCode, newIsExpense, id]
  );

  // Rename cascades: products store the slug, so re-point them
  let migrated = 0;
  if (newSlug !== cat.slug) {
    const [upd] = await db.execute('UPDATE products SET category = ? WHERE category = ?', [newSlug, cat.slug]);
    migrated = upd.affectedRows || 0;
  }

  // (Re)apply prefix to uncategorized products when a code is set/changed
  let reassigned = 0;
  if (newCode && newCode !== cat.code) {
    const like = newCode.replace(/([%_\\])/g, '\\$1') + '%';
    const [upd] = await db.execute(
      `UPDATE products SET category = ?
       WHERE UPPER(item_code) LIKE ? ESCAPE '\\\\'
         AND (category IS NULL OR category = '' OR category = 'uncategorized')`,
      [newSlug, like]
    );
    reassigned = upd.affectedRows || 0;
  }

  invalidateCodeCache();
  const [updated] = await db.execute('SELECT * FROM product_categories WHERE id = ?', [id]);
  return { category: updated[0], migrated, reassigned };
}

module.exports = {
  ensureTable,
  listCategories,
  findBySlug,
  matchCategoryByItemCode,
  createCategory,
  updateCategory,
  slugify,
  invalidateCodeCache,
};
