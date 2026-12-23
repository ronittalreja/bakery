// Restore events from backup with corrected dates.
// Backup rows were all stored ONE DAY EARLY (calendar toISOString bug),
// so intended date = stored IST date + 1 day.
// Exception: 'Children Day' was created by a script with the correct date already.
// Fixed events are regenerated for 2023..(currentYear+1); non-fixed keep their single date.

require('dotenv').config();
const db = require('../config/database');
const fs = require('fs');
const path = require('path');

const BACKUP_TABLE = 'tomorrow_ai_events_backup_20261210';
const BACKUP_SQL = path.join(__dirname, 'tomorrow_ai_events_backup_20261210.sql');
const FIRST_YEAR = 2023;

const NO_SHIFT_NAMES = new Set(['Children Day']); // already correct in backup

const istKey = (d) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(d);

const addDaysKey = (key, days) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

async function ensureBackupTable() {
  const [t] = await db.execute(
    `SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?`,
    [BACKUP_TABLE]
  );
  if (t[0].n > 0) {
    const [c] = await db.execute(`SELECT COUNT(*) n FROM ${BACKUP_TABLE}`);
    if (c[0].n > 0) return;
    await db.execute(`DROP TABLE ${BACKUP_TABLE}`); // empty/partial - rebuild
  }

  console.log('Backup table missing - restoring from SQL file...');
  const sql = fs.readFileSync(BACKUP_SQL, 'utf8');
  // Convert ISO literals ('2023-11-13T18:30:00.000Z') to MySQL DATETIME in IST
  const fixed = sql.replace(/'(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)'/g, (m, date, time) => {
    const d = new Date(`${date}T${time}`);
    if (isNaN(d)) return m;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).formatToParts(d).reduce((a, p) => (a[p.type] = p.value, a), {});
    return `'${parts.year}-${parts.month}-${parts.day} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}:${parts.second}'`;
  });
  const statements = fixed.split(/;\s*\n/).map(s => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    await db.execute(stmt);
  }
  console.log(`Executed ${statements.length} statements`);
}

async function main() {
  await ensureBackupTable();

  const [rows] = await db.execute(`SELECT * FROM ${BACKUP_TABLE} ORDER BY event_name, event_date`);
  console.log(`Backup rows: ${rows.length}`);

  const currentYear = new Date().getFullYear();
  const lastYear = currentYear + 1;

  // intendedKey per row
  const intended = rows.map(r => {
    const storedKey = istKey(new Date(r.event_date));
    const key = NO_SHIFT_NAMES.has(r.event_name.trim()) ? storedKey : addDaysKey(storedKey, 1);
    return { ...r, storedKey, intendedKey: key };
  });

  // Clear target table
  await db.execute('DELETE FROM tomorrow_ai_events');

  const fixedPatterns = new Map(); // name|store|MM-DD -> template row
  const singleRows = [];

  for (const r of intended) {
    if (Number(r.is_fixed_date) === 1) {
      const mmdd = r.intendedKey.slice(5);
      const gkey = `${r.store_id}|${r.event_name}|${mmdd}`;
      if (!fixedPatterns.has(gkey)) fixedPatterns.set(gkey, r);
    } else {
      singleRows.push(r);
    }
  }

  let inserted = 0;

  // Fixed events: generate FIRST_YEAR..lastYear for each month/day pattern
  for (const r of fixedPatterns.values()) {
    const mmdd = r.intendedKey.slice(5);
    for (let y = FIRST_YEAR; y <= lastYear; y++) {
      // skip Feb 29 in non-leap years
      if (mmdd === '02-29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) continue;
      const eventDate = `${y}-${mmdd}`;
      await db.execute(`
        INSERT IGNORE INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `, [r.event_name, r.event_type, eventDate, y, r.description, r.status || 'approved', r.store_id]);
      inserted++;
    }
  }

  // Non-fixed events: single corrected date (year follows the intended date)
  const seenSingles = new Set();
  for (const r of singleRows) {
    const year = parseInt(r.intendedKey.slice(0, 4), 10);
    const skey = `${r.store_id}|${r.event_name}|${r.intendedKey}|${year}`;
    if (seenSingles.has(skey)) continue;
    seenSingles.add(skey);
    await db.execute(`
      INSERT IGNORE INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status, is_fixed_date, store_id)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `, [r.event_name, r.event_type, r.intendedKey, year, r.description, r.status || 'approved', r.store_id]);
    inserted++;
  }

  console.log(`Inserted ${inserted} event rows (${fixedPatterns.size} fixed patterns, ${singleRows.length} single events)`);

  // Summary
  const [summary] = await db.execute(`
    SELECT event_name, MIN(event_date) first_date, MAX(event_date) last_date, COUNT(*) cnt
    FROM tomorrow_ai_events GROUP BY event_name ORDER BY event_name
  `);
  console.log('\n=== EVENTS ===');
  summary.forEach(s => {
    const f = istKey(new Date(s.first_date));
    const l = istKey(new Date(s.last_date));
    console.log(`${s.event_name}: ${s.cnt} rows, ${f} -> ${l}`);
  });

  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
