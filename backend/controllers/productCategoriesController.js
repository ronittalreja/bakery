const cats = require('../utils/productCategories');

const getCategories = async (req, res) => {
  try {
    const categories = await cats.listCategories();
    res.json({ success: true, categories });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createCategory = async (req, res) => {
  try {
    const { name, code, isExpense } = req.body || {};
    const { category, reassigned } = await cats.createCategory({ name, code, isExpense });
    res.json({ success: true, category, reassigned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

const updateCategory = async (req, res) => {
  try {
    const { category, migrated, reassigned } = await cats.updateCategory(req.params.id, req.body || {});
    if (!category) return res.status(404).json({ error: 'Category not found' });
    res.json({ success: true, category, migrated, reassigned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

module.exports = { getCategories, createCategory, updateCategory };
