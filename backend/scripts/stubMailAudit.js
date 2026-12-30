// Audit: for every ROS-stub credit note, check whether its CRDR PDF
// actually exists in the store's mailbox.
//
// Stub numbers look like 'MUM2324/CN/990' — the trailing digits are what
// Mongini puts in the mail subject ('CRDR-EMAIL-990', 'CRDR-EMAIL-74760').
// This script fetches SUBJECT headers for all CRDR-EMAIL / CREDIT NOTE
// mail (SINCE filter optional) and reports, per store:
//   stubs total | PDF found in mail | PDF NOT in mail (truly missing)
//
// Usage (from backend/):
//   node scripts/stubMailAudit.js [startYear]        # all stub stores
//   node scripts/stubMailAudit.js 2024 780830 1      # specific stores
require('dotenv').config();
const db = require('../config/database');
const imap = require('../utils/imapClient');

const HEADER_FIELDS = 'HEADER.FIELDS (SUBJECT)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// pull every subject line for CRDR-ish mail in All Mail
const fetchSubjects = (conn, uids) =>
  new Promise((resolve, reject) => {
    const out = [];
    (async () => {
      try {
        for (let i = 0; i < uids.length; i += 200) {
          const slice = uids.slice(i, i + 200);
          await new Promise((res, rej) => {
            const f = conn.fetch(slice, { bodies: [HEADER_FIELDS] });
            f.on('message', (m) => {
              let h = '';
              m.on('body', (st) => st.on('data', (d) => { h += d.toString('utf8'); }));
              m.once('end', () => {
                const mm = h.match(/Subject:\s*(.*)/i);
                if (mm) out.push(mm[1].trim());
              });
            });
            f.once('error', rej);
            f.once('end', res);
          });
        }
        resolve(out);
      } catch (e) { reject(e); }
    })();
  });

const main = async () => {
  const args = process.argv.slice(2);
  const sinceYear = /^\d{4}$/.test(args[0] || '') ? Number(args.shift()) : 2024;
  const since = new Date(`${sinceYear}-01-01T00:00:00Z`);

  // stores that still have stubs
  let storeIds = args.map(Number).filter(Boolean);
  if (!storeIds.length) {
    const [rows] = await db.execute(
      `SELECT DISTINCT store_id FROM credit_notes
       WHERE reason='ROS RECEIPT' AND JSON_LENGTH(COALESCE(items,'[]'))=0`
    );
    storeIds = rows.map((r) => r.store_id);
  }

  for (const storeId of storeIds) {
    const [cnRows] = await db.execute(
      `SELECT credit_note_number FROM credit_notes
       WHERE store_id = ? AND reason='ROS RECEIPT' AND JSON_LENGTH(COALESCE(items,'[]'))=0`,
      [storeId]
    );
    // trailing digits = the number Mongini uses in mail subjects
    const stubNums = new Map(); // num -> cn number
    for (const r of cnRows) {
      const n = String(r.credit_note_number || '').split('/').pop();
      if (/^\d+$/.test(n)) stubNums.set(n, r.credit_note_number);
    }
    if (!stubNums.size) { console.log(`store ${storeId}: no numeric stubs`); continue; }

    const [setups] = await db.execute(
      `SELECT * FROM store_setups WHERE store_id = ? AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
       ORDER BY id DESC LIMIT 1`, [storeId]
    );
    const setup = setups[0];
    if (!setup) { console.log(`store ${storeId}: no gmail setup`); continue; }

    let conn;
    try {
      conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
      await imap.openAllMail(conn);
      const crit = [];
      for (const s of ['CRDR-EMAIL', 'CREDIT NOTE']) {
        crit.push([['SUBJECT', s], ['SINCE', since]]);
      }
      const uids = new Set();
      for (const c of crit) {
        for (const u of await imap.searchUids(conn, c)) uids.add(Number(u));
      }
      const subjects = await fetchSubjects(conn, [...uids]);

      // numbers seen in any CRDR-ish subject
      const mailNums = new Set();
      for (const s of subjects) {
        const m = s.match(/(\d+)\s*$/);
        if (m) mailNums.add(m[1]);
        // also catch 'CRDR-EMAIL-12345' style mid-string numbers
        const m2 = s.match(/CRDR-EMAIL-(\d+)/i);
        if (m2) mailNums.add(m2[1]);
      }

      let found = 0;
      const missing = [];
      for (const [num, cn] of stubNums) {
        if (mailNums.has(num)) found++;
        else missing.push(cn);
      }
      console.log(`store ${storeId} (${setup.gmail_address}): stubs=${stubNums.size} pdfInMail=${found} missing=${missing.length}`);
      if (missing.length && missing.length <= 15) console.log('   missing:', missing.join(', '));
      else if (missing.length) console.log(`   e.g. missing: ${missing.slice(0, 8).join(', ')} ...`);
    } catch (e) {
      console.log(`store ${storeId}: MAILBOX FAIL ${e.message}`);
    } finally {
      if (conn) await imap.end(conn);
    }
    await sleep(500);
  }
  process.exit(0);
};

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
