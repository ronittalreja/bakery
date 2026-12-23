const db = require('../config/database');

async function syncLocalData() {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    console.log('Starting full historical sync for local database...\n');

    // Get all unique dates from invoices
    const [dates] = await connection.execute(`
      SELECT DISTINCT DATE(invoice_date) as sale_date 
      FROM invoices 
      WHERE invoice_date IS NOT NULL
      ORDER BY sale_date DESC
      LIMIT 100
    `);

    console.log(`Found ${dates.length} unique dates to sync`);

    let totalInserted = 0;
    let totalMatched = 0;
    let totalSkipped = 0;

    for (const dateRow of dates) {
      const syncDate = dateRow.sale_date;
      console.log(`\nSyncing date: ${syncDate}`);

      // 1. Fetch invoice items
      const [invoiceItems] = await connection.execute(
        `SELECT 
          DATE(i.invoice_date) as sale_date,
          ii.item_name,
          ii.qty,
          i.id as invoice_id
         FROM invoices i
         JOIN invoice_items ii ON i.id = ii.invoice_id
         WHERE DATE(i.invoice_date) = ?`,
        [syncDate]
      );

      console.log(`  Found ${invoiceItems.length} invoice items`);

      // 2. Fetch credit notes
      const [creditNotes] = await connection.execute(
        `SELECT 
          id,
          items,
          DATE(return_date) as return_date,
          DATE(date) as cn_date
         FROM credit_notes
         WHERE DATE(return_date) = ? OR DATE(date) = ?`,
        [syncDate, syncDate]
      );

      console.log(`  Found ${creditNotes.length} credit notes`);

      // 3. Parse credit note items
      const creditNoteMap = new Map();
      for (const cn of creditNotes) {
        try {
          const items = typeof cn.items === 'string' ? JSON.parse(cn.items) : cn.items;
          if (Array.isArray(items)) {
            for (const item of items) {
              const key = item.itemCode || item.description || item.item_name || item.name;
              if (key) {
                const existing = creditNoteMap.get(key) || { quantity: 0 };
                creditNoteMap.set(key, {
                  quantity: existing.quantity + (item.quantity || 0)
                });
              }
            }
          }
        } catch (e) {
          console.warn(`  Failed to parse credit note items for CN ${cn.id}`);
        }
      }

      // 4. Calculate net sales
      const netSalesMap = new Map();
      for (const invoiceItem of invoiceItems) {
        const itemName = invoiceItem.item_name;
        const invoiceQty = invoiceItem.qty;
        
        const creditNoteItem = creditNoteMap.get(itemName);
        const creditNoteQty = creditNoteItem ? creditNoteItem.quantity : 0;
        
        const netQty = Math.max(0, invoiceQty - creditNoteQty);
        
        if (netQty > 0) {
          netSalesMap.set(itemName, netQty);
        }
      }

      console.log(`  Calculated net sales for ${netSalesMap.size} unique items`);

      // 5. Map to ml_group_id and insert
      for (const [itemName, netQty] of netSalesMap) {
        const [products] = await connection.execute(
          `SELECT ml_group_id FROM tomorrow_ai_product_master WHERE name = ? LIMIT 1`,
          [itemName]
        );

        if (products.length > 0 && products[0].ml_group_id) {
          const mlGroupId = products[0].ml_group_id;
          
          // Check if record already exists
          const [existing] = await connection.execute(
            `SELECT id FROM tomorrow_ai_daily_sales WHERE sale_date = ? AND ml_group_id = ?`,
            [syncDate, mlGroupId]
          );

          if (existing.length === 0) {
            await connection.execute(
              `INSERT INTO tomorrow_ai_daily_sales (sale_date, ml_group_id, actual_sales) VALUES (?, ?, ?)`,
              [syncDate, mlGroupId, netQty]
            );
            totalInserted++;
          } else {
            // Update existing
            await connection.execute(
              `UPDATE tomorrow_ai_daily_sales SET actual_sales = ? WHERE sale_date = ? AND ml_group_id = ?`,
              [netQty, syncDate, mlGroupId]
            );
            totalMatched++;
          }
        } else {
          totalSkipped++;
        }
      }
    }

    await connection.commit();

    console.log('\n=== SYNC COMPLETE ===');
    console.log(`Total inserted: ${totalInserted}`);
    console.log(`Total updated: ${totalMatched}`);
    console.log(`Total skipped (not in product master): ${totalSkipped}`);

    // Verify
    const [count] = await db.execute('SELECT COUNT(*) as total FROM tomorrow_ai_daily_sales');
    console.log(`\nTotal records in tomorrow_ai_daily_sales: ${count[0].total}`);

    process.exit(0);
  } catch (error) {
    if (connection) await connection.rollback();
    console.error('Error:', error);
    process.exit(1);
  } finally {
    if (connection) connection.release();
  }
}

syncLocalData();
