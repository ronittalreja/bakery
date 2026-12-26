const logger = require('../utils/logger').createLogger('tomorrowAIEventController');
// Tomorrow AI Event Controller
// Handles event-based demand forecasting

const db = require('../config/database');
const { istDateString, istToday } = require('../utils/businessDates');

// Whole days between two 'YYYY-MM-DD' strings (timezone-independent)
function daysBetween(dateStr, todayStr) {
  return Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${todayStr}T00:00:00Z`)) / 86400000);
}

/**
 * Get next upcoming event
 */
async function getNextEvent(req, res) {
  try {
    const today = istToday();

    const [events] = await db.execute(`
      SELECT
        id,
        event_name,
        event_type,
        event_date,
        year,
        description
      FROM tomorrow_ai_events
      WHERE event_date >= ? AND status = 'approved'
      ORDER BY event_date ASC
      LIMIT 1
    `, [today]);
    
    if (events.length === 0) {
      return res.json({ success: true, data: null });
    }
    
    const event = events[0];
    const daysToGo = daysBetween(istDateString(event.event_date), today);
    
    res.json({
      success: true,
      data: {
        ...event,
        days_to_go: daysToGo
      }
    });
    
  } catch (error) {
    logger.error('Error getting next event:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Get upcoming events
 */
async function getUpcomingEvents(req, res) {
  try {
    const today = istToday();
    const limit = req.query.limit ? parseInt(req.query.limit) : null;
    const safeLimit = limit !== null && !isNaN(limit) ? Math.min(Math.max(limit, 1), 500) : null;

    if (!today) {
      return res.status(400).json({ success: false, error: 'Invalid date' });
    }

    logger.debug('getUpcomingEvents - today:', today, 'limit:', safeLimit ?? 'all');

    // Use hardcoded LIMIT to avoid parameter binding issues; no LIMIT when limit not provided
    const limitClause = safeLimit !== null ? ` LIMIT ${safeLimit}` : '';
    const query = `SELECT id, event_name, event_type, event_date, year, description FROM tomorrow_ai_events WHERE event_date >= ? AND status = 'approved' ORDER BY event_date ASC${limitClause}`;
    const [events] = await db.execute(query, [String(today)]);

    const eventsWithDays = events.map(event => {
      const daysToGo = daysBetween(istDateString(event.event_date), today);
      return {
        ...event,
        days_to_go: daysToGo
      };
    });

    res.json({ success: true, data: eventsWithDays });

  } catch (error) {
    logger.error('Error getting upcoming events:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Get event forecast with historical comparison
 * Handles fixed-date events (same date each year) and dynamic-date events (different dates)
 */
async function getEventForecast(req, res) {
  try {
    const { eventId, eventName, year } = req.query;
    const storeId = req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    if (!eventId && !eventName) {
      return res.status(400).json({ success: false, error: 'eventId or eventName required' });
    }

    const currentYear = parseInt(istToday().slice(0, 4));
    const targetYear = year ? parseInt(year) : currentYear;

    // Get ALL events with same name, year, and store_id
    const [allEvents] = await db.execute(`
      SELECT * FROM tomorrow_ai_events 
      WHERE event_name = ? AND year = ? AND store_id = ?
    `, [eventName, targetYear, storeId]);

    if (allEvents.length === 0) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }

    const event = allEvents[0];
    const eventDates = allEvents.map(e => new Date(e.event_date));
    const isFixedDate = event.is_fixed_date === 1 || event.is_fixed_date === true;

    logger.debug(`Event: ${event.event_name}, is_fixed_date: ${isFixedDate}, store_id: ${storeId}, event_dates: ${eventDates.map(d => istDateString(d)).join(', ')}`);

    // Calculate dynamic year window (current-1, current-2, current-3)
    const historicalYears = [targetYear - 1, targetYear - 2, targetYear - 3];

    // One row per ML group. Name/product_id come from the LATEST created
    // product in the group (renamed/re-coded duplicates collapse into it).
    // Only groups whose DISPLAY members are ALL approved are forecast.
    const [products] = await db.execute(`
      SELECT
        SUBSTRING_INDEX(GROUP_CONCAT(pm.product_id ORDER BY pm.id DESC SEPARATOR '|||'), '|||', 1) as product_id,
        SUBSTRING_INDEX(GROUP_CONCAT(pm.name ORDER BY pm.id DESC SEPARATOR '|||'), '|||', 1) as name,
        pm.ml_group_id
      FROM tomorrow_ai_product_master pm
      WHERE pm.item_type = 'DISPLAY'
        AND pm.active = TRUE
        AND pm.ml_group_id IS NOT NULL
        AND pm.ml_group_id != '0'
      GROUP BY pm.ml_group_id
      HAVING SUM(CASE WHEN pm.mapping_status != 'approved' THEN 1 ELSE 0 END) = 0
      ORDER BY name ASC
    `);

    logger.debug(`Fetching forecast for ${products.length} products, event: ${event.event_name}, years: [${targetYear}, ...historicalYears]`);

    // Optimized: Get all historical sales in a single query
    const mlGroupIds = products.map(p => p.ml_group_id).filter(id => id != null);
    const allYears = [targetYear, ...historicalYears];

    let historicalSales = [];
    if (mlGroupIds.length > 0) {
      const placeholders = mlGroupIds.map(() => '?').join(',');
      const yearPlaceholders = allYears.map(() => '?').join(',');

      // Build date ranges for each year based on event type
      // For target year, use ALL selected event dates
      // For historical years, fetch events with same name and use their dates
      
      let dateConditions = [];

      // Format a Date as YYYY-MM-DD in IST (server TZ independent - event_date
      // is stored as IST midnight which is the previous day in UTC)
      const fmtLocal = (d) =>
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(d);

      // For target year - use all selected event dates (event date only, no prior-day window)
      if (eventDates.length > 0) {
        const targetYearDateConditions = eventDates.map(eventDate => {
          const eventDay = fmtLocal(eventDate);
          return `(YEAR(ds.sale_date) = ${targetYear} AND ds.sale_date = '${eventDay}')`;
        }).join(' OR ');
        dateConditions.push(targetYearDateConditions);
      }

      // For historical years - fetch events with same name and use their dates
      for (const historicalYear of historicalYears) {
        const [historicalEvents] = await db.execute(`
          SELECT event_date FROM tomorrow_ai_events
          WHERE event_name = ? AND year = ? AND store_id = ?
        `, [event.event_name, historicalYear, storeId]);

        if (historicalEvents.length > 0) {
          const historicalDateConditions = historicalEvents.map(e => {
            const eventDay = fmtLocal(new Date(e.event_date));
            return `(YEAR(ds.sale_date) = ${historicalYear} AND ds.sale_date = '${eventDay}')`;
          }).join(' OR ');
          dateConditions.push(historicalDateConditions);
        } else if (isFixedDate && eventDates.length > 0) {
          // For fixed events, if no event exists for historical year, use same month/day from target year
          const historicalDateConditions = eventDates.map(eventDate => {
            const shifted = new Date(eventDate);
            shifted.setFullYear(historicalYear);
            const eventDay = fmtLocal(shifted);
            return `(YEAR(ds.sale_date) = ${historicalYear} AND ds.sale_date = '${eventDay}')`;
          }).join(' OR ');
          dateConditions.push(historicalDateConditions);
          logger.debug(`No event found for ${historicalYear}, using fixed date pattern from target year`);
        }
      }

      const finalDateCondition = dateConditions.length > 0 ? dateConditions.join(' OR ') : '1=0';

      [historicalSales] = await db.execute(`
        SELECT
          ds.ml_group_id,
          ds.sale_date,
          ds.actual_sales,
          YEAR(ds.sale_date) as event_year
        FROM tomorrow_ai_daily_sales ds
        WHERE ds.ml_group_id IN (${placeholders}) AND ds.store_id = ?
          AND (${finalDateCondition})
        ORDER BY ds.sale_date ASC
      `, [...mlGroupIds, storeId]);
    }

    logger.debug(`Found ${historicalSales.length} historical sales records`);

    // Group by ml_group_id and year
    const salesByGroupAndYear = {};
    historicalSales.forEach(sale => {
      const key = `${sale.ml_group_id}_${sale.event_year}`;
      if (!salesByGroupAndYear[key]) {
        salesByGroupAndYear[key] = 0;
      }
      salesByGroupAndYear[key] += sale.actual_sales;
    });

    const forecasts = [];

    for (const product of products) {
      // Get sales for this product by year
      const salesByYear = {};
      historicalYears.forEach(y => {
        const key = `${product.ml_group_id}_${y}`;
        salesByYear[y] = salesByGroupAndYear[key] || 0;
      });

      // Calculate prediction (simple average of historical years)
      const historicalValues = historicalYears.map(y => salesByYear[y]).filter(v => v !== undefined && v > 0);
      const prediction = historicalValues.length > 0
        ? Math.round(historicalValues.reduce((a, b) => a + b, 0) / historicalValues.length)
        : 0;

      // Skip if all historical years have zero sales
      if (historicalValues.length === 0) {
        continue;
      }

      // Recommended order (10% buffer)
      const recommendedOrder = Math.ceil(prediction * 1.1);

      // Build dynamic historical object
      const historical = {};
      historical[targetYear] = salesByYear[targetYear] || null;
      historicalYears.forEach(y => {
        historical[y] = salesByYear[y] || null;
      });

      forecasts.push({
        product_id: product.product_id,
        product_name: product.name,
        ml_group_id: product.ml_group_id,
        prediction: prediction,
        recommended_order: recommendedOrder,
        historical: historical
      });
    }

    res.json({
      success: true,
      data: {
        event: event,
        forecasts: forecasts,
        year_window: {
          prediction_year: targetYear,
          historical_years: historicalYears
        }
      }
    });

  } catch (error) {
    logger.error('Error getting event forecast:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Get 7-day event pattern for a product
 */
async function getEventPattern(req, res) {
  try {
    const { eventId, eventName, year, mlGroupId } = req.query;
    const storeId = req.user?.store_id;

    if (!storeId) {
      return res.status(400).json({ success: false, error: 'User store_id not found' });
    }

    if (!eventId && !eventName) {
      return res.status(400).json({ success: false, error: 'eventId or eventName required' });
    }

    if (!mlGroupId) {
      return res.status(400).json({ success: false, error: 'mlGroupId required' });
    }

    // Get event - handle undefined parameters (events are global)
    let query, params;
    if (eventId && eventName && year) {
      query = `SELECT * FROM tomorrow_ai_events WHERE event_name = ? AND year = ?`;
      params = [eventName, year];
    } else if (eventId && eventName) {
      query = `SELECT * FROM tomorrow_ai_events WHERE (id = ? OR event_name = ?)`;
      params = [eventId, eventName];
    } else if (eventId) {
      query = `SELECT * FROM tomorrow_ai_events WHERE id = ?`;
      params = [eventId];
    } else if (eventName && year) {
      query = `SELECT * FROM tomorrow_ai_events WHERE event_name = ? AND year = ?`;
      params = [eventName, year];
    } else {
      query = `SELECT * FROM tomorrow_ai_events WHERE event_name = ?`;
      params = [eventName];
    }

    const [events] = await db.execute(query, params);
    
    if (events.length === 0) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }
    
    const event = events[0];
    
    // Get sales pattern around the event (7 days before to event day) - filter by store_id
    const [patternData] = await db.execute(`
      SELECT 
        ds.sale_date,
        ds.actual_sales,
        DATEDIFF(ds.sale_date, e.event_date) as days_to_event
      FROM tomorrow_ai_daily_sales ds
      CROSS JOIN tomorrow_ai_events e
      WHERE ds.ml_group_id = ?
          AND ds.store_id = ?
          AND e.event_name = ?
          AND e.year = ?
          AND ds.sale_date BETWEEN DATE_SUB(e.event_date, INTERVAL 7 DAY) AND e.event_date
      ORDER BY e.year ASC, days_to_event ASC
    `, [mlGroupId, storeId, event.event_name, event.year]);
    
    // Group by days_to_event and average across years
    const patternByDay = {};
    for (let i = -7; i <= 0; i++) {
      patternByDay[i] = [];
    }
    
    patternData.forEach(row => {
      const day = row.days_to_event;
      if (patternByDay[day] !== undefined) {
        patternByDay[day].push(row.actual_sales);
      }
    });
    
    const averagedPattern = {};
    for (let i = -7; i <= 0; i++) {
      const values = patternByDay[i];
      if (values.length > 0) {
        averagedPattern[i] = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
      } else {
        averagedPattern[i] = null;
      }
    }
    
    res.json({
      success: true,
      data: {
        event: event,
        pattern: averagedPattern
      }
    });
    
  } catch (error) {
    logger.error('Error getting event pattern:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Get all events for management
 */
async function getAllEvents(req, res) {
  try {
    const [events] = await db.execute(`
      SELECT id, event_name, event_type, event_date, year, description, status
      FROM tomorrow_ai_events
      ORDER BY event_date ASC
    `);

    res.json({ success: true, data: events });
  } catch (error) {
    logger.error('Error getting all events:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Update event status (approve/reject)
 */
async function updateEventStatus(req, res) {
  try {
    const { eventId } = req.params;
    const { status } = req.body;

    if (!['approved', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid status' });
    }

    await db.execute(`
      UPDATE tomorrow_ai_events
      SET status = ?
      WHERE id = ?
    `, [status, eventId]);

    res.json({ success: true, message: 'Event status updated' });
  } catch (error) {
    logger.error('Error updating event status:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Create a new event
 */
async function createEvent(req, res) {
  try {
    const { event_name, event_type, event_date, year, description, status } = req.body;

    if (!event_name || !event_type || !event_date || !year) {
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    }

    // Normalize to YYYY-MM-DD. ISO timestamps are interpreted in IST (business tz)
    // so '2026-12-21T18:30:00.000Z' (IST midnight Dec 22) becomes '2026-12-22'.
    const toDateKey = (v) => {
      const s = (v || '').toString();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const d = new Date(s);
      if (isNaN(d)) return null;
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(d);
    };

    const formattedDate = toDateKey(event_date);
    if (!formattedDate) {
      return res.status(400).json({ success: false, error: 'Invalid event_date' });
    }

    const storeId = req.user?.store_id;
    if (!storeId) {
      return res.status(400).json({ success: false, error: 'Store context required' });
    }
    const isFixed = event_type === 'fixed';

    // For fixed events, create entries for multiple years
    if (isFixed) {
      // Extract month and day directly from the normalized date string
      const [m, d] = formattedDate.split('-').slice(1).map(Number);

      // Cover all previous years (sales data starts 2023) through next year.
      // A cron job (jobs/rollForwardFixedEvents.js) rolls this forward every Oct 31.
      const currentYear = parseInt(istToday().slice(0, 4));
      const startYear = 2023;
      const endYear = Math.max(currentYear + 1, parseInt(year) || 0);
      const yearsToCreate = [];
      for (let y = startYear; y <= endYear; y++) {
        yearsToCreate.push(y);
      }

      const insertedIds = [];
      for (const targetYear of yearsToCreate) {
        const yearDate = `${targetYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

        // Idempotent: replace any existing row for the same name+store+year+month+day
        await db.execute(`
          DELETE FROM tomorrow_ai_events
          WHERE event_name = ? AND store_id = ? AND year = ?
            AND MONTH(event_date) = ? AND DAY(event_date) = ?
        `, [event_name, storeId, targetYear, m, d]);

        const [result] = await db.execute(`
          INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [event_name, event_type, yearDate, targetYear, description, status || 'approved', true, storeId]);

        insertedIds.push(result.insertId);
      }

      res.json({ success: true, data: { ids: insertedIds, years: yearsToCreate } });
    } else {
      // For non-fixed events, create single event for the specified year (idempotent per date)
      await db.execute(`
        DELETE FROM tomorrow_ai_events
        WHERE event_name = ? AND store_id = ? AND year = ? AND DATE(event_date) = ?
      `, [event_name, storeId, parseInt(year), formattedDate]);

      const [result] = await db.execute(`
        INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [event_name, event_type, formattedDate, year, description, status || 'approved', false, storeId]);

      res.json({ success: true, data: { id: result.insertId } });
    }
  } catch (error) {
    logger.error('Error creating event:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Delete an event
 */
async function deleteEvent(req, res) {
  try {
    const { eventId } = req.params;

    // Get the event details first to find all related events
    const [events] = await db.execute(`
      SELECT event_name, year, store_id, is_fixed_date
      FROM tomorrow_ai_events
      WHERE id = ?
    `, [eventId]);

    if (events.length === 0) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }

    const event = events[0];

    if (event.is_fixed_date) {
      // Fixed-date events recur every year - delete across ALL years for this store
      await db.execute(`
        DELETE FROM tomorrow_ai_events
        WHERE event_name = ? AND store_id = ?
      `, [event.event_name, event.store_id]);
    } else {
      // Non-fixed events are year-specific - delete same name/year/store only
      await db.execute(`
        DELETE FROM tomorrow_ai_events
        WHERE event_name = ? AND year = ? AND store_id = ?
      `, [event.event_name, event.year, event.store_id]);
    }

    res.json({ success: true, message: 'Event deleted' });
  } catch (error) {
    logger.error('Error deleting event:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Update event dates (for multi-date selection)
 */
async function updateEventDates(req, res) {
  try {
    const { eventId } = req.params;
    const { dates } = req.body;

    if (!dates || !Array.isArray(dates) || dates.length === 0) {
      return res.status(400).json({ success: false, error: 'Invalid dates array' });
    }

    // Get the event details first
    const [events] = await db.execute(`
      SELECT event_name, event_type, year, description, status, is_fixed_date, store_id
      FROM tomorrow_ai_events
      WHERE id = ?
    `, [eventId]);

    if (events.length === 0) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }

    const event = events[0];

    // Delete ALL events with the same name, year, and store_id to avoid duplicates
    await db.execute(`
      DELETE FROM tomorrow_ai_events
      WHERE event_name = ? AND year = ? AND store_id = ?
    `, [event.event_name, event.year, event.store_id]);

    // Create new events for each selected date (normalize to YYYY-MM-DD, IST for ISO input)
    for (const date of dates) {
      const s = (date || '').toString();
      let formattedDate;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        formattedDate = s;
      } else {
        const d = new Date(s);
        if (isNaN(d)) continue;
        formattedDate = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(d);
      }

      await db.execute(`
        INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [event.event_name, event.event_type, formattedDate, event.year, event.description, event.status, event.is_fixed_date, event.store_id]);
    }

    res.json({ success: true, message: 'Event dates updated' });
  } catch (error) {
    logger.error('Error updating event dates:', error);
    res.status(500).json({ success: false, error: error.message });
  }
}

module.exports = {
  getNextEvent,
  getUpcomingEvents,
  getEventForecast,
  getEventPattern,
  getAllEvents,
  updateEventStatus,
  createEvent,
  deleteEvent,
  updateEventDates
};
