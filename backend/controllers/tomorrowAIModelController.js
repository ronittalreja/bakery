const logger = require('../utils/logger').createLogger('tomorrowAIModelController');
// Tomorrow AI Model Controller
// Handles ML model training and prediction generation

const db = require('../config/database');
const { istToday } = require('../utils/businessDates');

/**
 * Train ML model with historical data
 * Uses a simple regression approach for demand forecasting
 */
async function trainModel(req, res) {
  try {
    const { startDate, endDate } = req.body;
    const storeId = req.user?.store_id;

    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        error: 'startDate and endDate are required'
      });
    }

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    logger.debug(`Training model with data from ${startDate} to ${endDate}, store_id: ${storeId}`);

    // Get all DISPLAY products (global catalog), one row per ml_group
    const [displayProducts] = await db.execute(`
      SELECT ml_group_id, MAX(name) as name
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND active = TRUE AND ml_group_id IS NOT NULL
      GROUP BY ml_group_id
    `);

    logger.debug(`Training models for ${displayProducts.length} products`);

    const modelResults = [];

    for (const product of displayProducts) {
      const mlGroupId = product.ml_group_id;
      const result = await trainProductModel(mlGroupId, startDate, endDate, storeId);
      modelResults.push({
        ml_group_id: mlGroupId,
        product_name: product.name,
        ...result
      });
    }

    logger.debug(`✓ Model training completed for ${modelResults.length} products`);

    res.json({
      success: true,
      message: 'Model training completed',
      data: {
        modelsTrained: modelResults.length,
        results: modelResults
      }
    });

  } catch (error) {
    logger.error('Error training model:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * Train model for a single product
 * Computes a baseline forecast from the store's own daily sales.
 * Replace with a real ML model later - the shape stays the same.
 */
async function trainProductModel(mlGroupId, startDate, endDate, storeId) {
  try {
    const [rows] = await db.execute(`
      SELECT actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE ml_group_id = ? AND store_id = ? AND sale_date BETWEEN ? AND ?
      ORDER BY sale_date ASC
    `, [mlGroupId, storeId, startDate, endDate]);

    if (rows.length < 30) {
      return {
        status: 'skipped',
        reason: 'Insufficient data (need at least 30 records)',
        records: rows.length
      };
    }

    const sales = rows.map(r => Number(r.actual_sales) || 0);
    const avg = (arr) => arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

    return {
      status: 'success',
      records: rows.length,
      model: {
        type: 'baseline_average',
        parameters: {
          avgSales: avg(sales),
          avgRolling7: avg(sales.slice(-7)),
          avgRolling14: avg(sales.slice(-14)),
          avgRolling28: avg(sales.slice(-28))
        }
      }
    };

  } catch (error) {
    logger.error(`Error training model for ${mlGroupId}:`, error);
    return {
      status: 'error',
      error: error.message
    };
  }
}

/**
 * Generate prediction for tomorrow
 */
async function generatePrediction(req, res) {
  try {
    const { predictionDate } = req.body;
    const targetDate = predictionDate || istToday();
    const storeId = req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    logger.debug(`Generating predictions for ${targetDate}, store_id: ${storeId}`);

    // Get all DISPLAY products (global catalog)
    const [displayProducts] = await db.execute(`
      SELECT DISTINCT ml_group_id, product_id, name
      FROM tomorrow_ai_product_master
      WHERE item_type = 'DISPLAY' AND active = TRUE
    `);

    const predictions = [];

    for (const product of displayProducts) {
      const prediction = await predictForProduct(product, targetDate, storeId);
      predictions.push(prediction);
    }

    // Save predictions to database
    for (const pred of predictions) {
      await db.execute(`
        INSERT INTO tomorrow_ai_predictions 
        (prediction_date, product_id, ml_group_id, predicted_demand, recommended_order, model_version, store_id)
        VALUES (?, ?, ?, ?, ?, 'v1.0', ?)
        ON DUPLICATE KEY UPDATE
        predicted_demand = VALUES(predicted_demand),
        recommended_order = VALUES(recommended_order),
        prediction_generated_at = CURRENT_TIMESTAMP
      `, [
        targetDate,
        pred.product_id,
        pred.ml_group_id,
        pred.predicted_demand,
        pred.recommended_order,
        storeId
      ]);
    }

    logger.debug(`✓ Generated ${predictions.length} predictions for ${targetDate}`);

    res.json({
      success: true,
      message: 'Predictions generated successfully',
      data: {
        predictionDate: targetDate,
        predictions: predictions
      }
    });

  } catch (error) {
    logger.error('Error generating predictions:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * Predict for a single product
 */
async function predictForProduct(product, targetDate, storeId) {
  try {
    const mlGroupId = product.ml_group_id;
    const productId = product.product_id;

    // Get recent sales for this product (this store's sales only)
    const [recentSales] = await db.execute(`
      SELECT actual_sales
      FROM tomorrow_ai_daily_sales
      WHERE ml_group_id = ? AND sale_date < ? AND store_id = ?
      ORDER BY sale_date DESC
      LIMIT 7
    `, [mlGroupId, targetDate, storeId]);

    // Calculate rolling average
    const sales = recentSales.map(s => s.actual_sales);
    const avgSales = sales.length > 0 
      ? Math.round(sales.reduce((a, b) => a + b, 0) / sales.length)
      : 0;

    // Simple prediction: use rolling average with small buffer
    const predictedDemand = avgSales;
    const recommendedOrder = Math.ceil(predictedDemand * 1.1); // 10% safety buffer

    return {
      product_id: productId,
      ml_group_id: mlGroupId,
      product_name: product.name,
      predicted_demand: predictedDemand,
      recommended_order: recommendedOrder
    };

  } catch (error) {
    logger.error(`Error predicting for ${product.ml_group_id}:`, error);
    return {
      product_id: product.product_id,
      ml_group_id: product.ml_group_id,
      product_name: product.name,
      predicted_demand: 0,
      recommended_order: 0,
      error: error.message
    };
  }
}

/**
 * Get predictions for a date
 */
async function getPredictions(req, res) {
  try {
    const { predictionDate } = req.query;
    const targetDate = predictionDate || istToday();
    const storeId = req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    const [predictions] = await db.execute(`
      SELECT 
        p.prediction_date,
        p.product_id,
        p.ml_group_id,
        pm.name as product_name,
        p.predicted_demand,
        p.recommended_order,
        p.model_version,
        p.prediction_generated_at,
        p.actual_sales
      FROM tomorrow_ai_predictions p
      JOIN tomorrow_ai_product_master pm ON p.ml_group_id = pm.ml_group_id
      WHERE p.prediction_date = ? AND p.store_id = ?
      ORDER BY p.recommended_order DESC
    `, [targetDate, storeId]);

    res.json({
      success: true,
      data: predictions
    });

  } catch (error) {
    logger.error('Error fetching predictions:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

module.exports = {
  trainModel,
  generatePrediction,
  getPredictions
};
