// Fast CRDR-only re-pass for one store — heals ROS stubs quickly.
//
// Why it's fast: it never downloads whole messages. Pass 1 fetches only
// headers + BODYSTRUCTURE (tiny), picks PDF parts that are small and not
// ledger/statement files, then pass 2 downloads JUST those body parts and
// POSTs them to /api/credit-notes/upload. Big GRM/ledger PDFs (>MAX_BYTES
// or ledger-ish names) are skipped without a single byte of download.
//
// Candidates = union of:
//   A. store_setup_item_log  — crdr tasks, skipped/failed (UID + task mailbox)
//   B. store_upload_log      — crdr duplicate/failed (RFC id -> UID in All Mail)
//   C. All Mail SUBJECT search for CRDR-EMAIL / CREDIT NOTE (catches PDFs
//      that were never logged at all — the ones stubs are waiting on)
//
// Prereq: node scripts/localUploadServer.js running (receives uploads :5000)
//
// Usage (from backend/):
//   node scripts/fastCrdr.js [store_id] [maxBytesMB] [limit]
//   node scripts/fastCrdr.js 870830        # R2239, 8MB part cap
//   node scripts/fastCrdr.js 870830 4      # 4MB cap — stricter/fastest
//   node scripts/fastCrdr.js 870830 8 0 2024  # only mail dated 2024 onward
require('dotenv').config();
const db = require('../config/database');
const imap = require('../utils/imapClient');
const worker = require('../jobs/storeSetupWorker');

// store arg: single id, comma list (780830,1), or 'all' = every store that
// still has ROS stubs
const STORE_ARG = process.argv[2] || '870830';
const MAX_BYTES = (Number(process.argv[3]) || 8) * 1024 * 1024;
const LIMIT = Number(process.argv[4]) || Infinity;
const SINCE = process.argv[5] ? new Date(`${process.argv[5]}-01-01T00:00:00Z`) : null;
const CONCURRENCY = 4;

// ledger/statement/GRM prints are not credit notes — skip by name AND size
const SKIP_NAME = /ledger|statement|ledgerprinting|sales?\s*report|account\s*statement/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- BODYSTRUCTURE parsing ----------
// node-imap struct shape (verified live):
//   [ {type,params,...}, [ {partID,type,subtype,params,encoding,size,...}, ...childArrays] ]
// Each nested array's [0] is a node descriptor; further elements are ITS
// children. partID is already the dotted fetch spec ('2', '2.1', ...).
const paramGet = (params, ...keys) => {
  if (!params || typeof params !== 'object') return '';
  for (const k of keys) {
    for (const pk of Object.keys(params)) {
      if (pk.toLowerCase() === k) {
        let v = params[pk];
        if (typeof v === 'string' && /^utf-?8''/i.test(v)) v = decodeURIComponent(v.slice(6));
        return String(v);
      }
    }
  }
  return '';
};

const pdfParts = (struct) => {
  const out = [];
  if (!Array.isArray(struct) || !struct.length) return out;
  const node = struct[0];
  if (!node || typeof node !== 'object' || Array.isArray(node)) return out;
  const children = struct.slice(1).filter(Array.isArray);
  if (children.length) {
    for (const child of children) out.push(...pdfParts(child));
    return out;
  }
  const filename = paramGet(node.params, 'name', 'filename');
  const isPdf = /pdf/i.test(node.subtype || '') || /\.pdf$/i.test(filename) || /pdf/i.test(node.type || '');
  if (isPdf) {
    out.push({
      part: node.partID || '1',
      filename: filename || 'attachment.pdf',
      size: Number(node.size) || 0,
      encoding: String(node.encoding || '').toUpperCase(),
    });
  }
  return out;
};

// IMAP serves body parts still transfer-encoded — decode before upload.
const decodePart = (buf, encoding) => {
  if (encoding === 'BASE64') return Buffer.from(buf.toString('binary').replace(/\s+/g, ''), 'base64');
  if (encoding === 'QUOTED-PRINTABLE') {
    const s = buf.toString('binary')
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return Buffer.from(s, 'binary');
  }
  return buf; // 7BIT / 8BIT / BINARY — already raw
};

// ---------- IMAP helpers ----------
const HEADER_FIELDS = 'HEADER.FIELDS (SUBJECT FROM DATE MESSAGE-ID)';

const fetchStruct = (conn, uids, onProgress) =>
  new Promise((resolve, reject) => {
    const out = [];
    // node-imap returns only ONE message for a comma-joined range string —
    // pass the UID array itself (same as imapClient.fetchMeta).
    const fetch = conn.fetch(uids, { bodies: [HEADER_FIELDS], struct: true });
    fetch.on('message', (m) => {
      let headerText = '';
      let attrs = {};
      m.on('body', (s) => s.on('data', (d) => { headerText += d.toString('utf8'); }));
      m.once('attributes', (a) => { attrs = a || {}; });
      m.once('end', () => {
        const h = {};
        let key = null;
        for (const line of headerText.split(/\r?\n/)) {
          if (/^\s/.test(line) && key) { h[key] += ' ' + line.trim(); continue; }
          const i = line.indexOf(':');
          if (i <= 0) continue;
          key = line.slice(0, i).trim().toLowerCase();
          h[key] = line.slice(i + 1).trim();
        }
        out.push({
          uid: attrs.uid,
          subject: h.subject || '',
          date: h.date || '',
          messageId: h['message-id'] || '',
          parts: pdfParts(attrs.struct),
        });
      });
    });
    fetch.once('error', reject);
    fetch.once('end', () => { onProgress?.(out.length); resolve(out); });
  });

// fetch ONE body part -> Buffer. node-imap allows only ONE active fetch per
// connection — serialize all part fetches through this queue or they collide.
let fetchQueue = Promise.resolve();
const fetchPart = (conn, uid, part) => {
  const p = fetchQueue.then(() => fetchPartRaw(conn, uid, part));
  fetchQueue = p.catch(() => {});
  return p;
};
const fetchPartRaw = (conn, uid, part) =>
  new Promise((resolve, reject) => {
    let chunks = [];
    const fetch = conn.fetch(String(uid), { bodies: [part] });
    fetch.on('message', (m) => {
      m.on('body', (s) => {
        s.on('data', (d) => chunks.push(d));
        s.once('end', () => {});
      });
    });
    fetch.once('error', reject);
    fetch.once('end', () => resolve(Buffer.concat(chunks)));
  });

// ---------- upload ----------
const uploadCrdr = async ({ buffer, filename, storeId, token, uid, messageId }) =>
  worker.uploadPdf({
    buffer, filename, docType: 'crdr', storeId, token,
    sourceRef: { uid, messageId, filename },
  });

const ICON = { uploaded: '✓', skipped: '•', failed: '✗' };

const runStore = async (STORE_ID) => {
  const stats = { up: 0, dup: 0, fail: 0, skipFile: 0, miss: 0, msgs: 0 };

  // latest setup with creds (any run_kind)
  const [setups] = await db.execute(
    `SELECT * FROM store_setups WHERE store_id = ? AND gmail_app_password IS NOT NULL AND gmail_app_password != ''
     ORDER BY id DESC LIMIT 1`, [STORE_ID]
  );
  const setup = setups[0];
  if (!setup) { console.log(`store ${STORE_ID}: no gmail setup — skipped`); return; }
  console.log(`store ${STORE_ID} — ${setup.gmail_address}`);

  // let, not const — refreshed mid-sweep when the JWT expires (401s on
  // big stores like R3309's ~1100 uploads)
  let token = await worker.uploadTokenFor(setup);

  // ---- collect candidate UIDs, grouped by mailbox folder ----
  // key: mailbox -> Set(uid)
  const byBox = new Map();
  const add = (box, uid) => {
    const b = box || 'INBOX';
    if (!byBox.has(b)) byBox.set(b, new Set());
    byBox.get(b).add(Number(uid));
  };

  // A. setup item-log crdr skips/fails
  const [aRows] = await db.execute(
    `SELECT il.message_id AS uid, t.mailbox
     FROM store_setup_item_log il
     JOIN store_setup_tasks t ON t.id = il.task_id
     JOIN store_setups s ON s.id = t.setup_id
     WHERE s.store_id = ? AND t.doc_type = 'crdr' AND il.status IN ('skipped','failed')`,
    [STORE_ID]
  );
  for (const r of aRows) if (/^\d+$/.test(String(r.uid))) add(r.mailbox, r.uid);
  console.log(`A. item-log crdr skips/fails: ${aRows.length} row(s)`);

  // C. All Mail subject search — catches CRDR PDFs never logged
  // (deferred until we have a connection)

  // B handled per-mailbox after connect (needs RFC->UID lookup in All Mail)
  const [bRows] = await db.execute(
    `SELECT DISTINCT message_id FROM store_upload_log
     WHERE source_store_id = ? AND doc_type = 'crdr' AND status IN ('duplicate','failed') AND message_id LIKE '<%>'`,
    [STORE_ID]
  );
  console.log(`B. upload-log crdr dup/fail: ${bRows.length} message-id(s)`);

  const rfcIds = bRows.map(r => r.message_id);

  // ---- process one mailbox folder ----
  const processBox = async (box, uidSet) => {
    let conn;
    try {
      conn = await imap.connect(setup.gmail_address, setup.gmail_app_password);
      await imap.openMailbox(conn, box);
      console.log(`\n=== [${box}] ${uidSet.size} candidate message(s) ===`);

      // C. subject-search catch-up (All Mail only)
      if (box === '[Gmail]/All Mail' || box === 'All Mail') {
        for (const subj of ['CRDR-EMAIL', 'CREDIT NOTE']) {
          try {
            const crit = [['SUBJECT', subj]];
            if (SINCE) crit.push(['SINCE', SINCE]);
            const uids = await imap.searchUids(conn, crit);
            for (const u of uids) uidSet.add(Number(u));
            console.log(`   + subject "${subj}": ${uids.length} msg(s)`);
          } catch (e) { console.log(`   subject search "${subj}" failed: ${e.message}`); }
        }
      }

      // resolve RFC ids -> uids (All Mail only)
      if (rfcIds.length && (box === '[Gmail]/All Mail' || box === 'All Mail')) {
        for (const mid of rfcIds) {
          const uid = await imap.findUidByMessageId(conn, mid);
          if (uid) uidSet.add(Number(uid)); else stats.miss++;
        }
      }

      const uids = [...uidSet];
      if (!uids.length) return;

      // pass 1: headers + struct, chunked — decide which parts to fetch
      let candidates = []; // {uid, messageId, subject, date, parts:[{part,filename}]}
      const CHUNK = 100;
      for (let i = 0; i < uids.length; i += CHUNK) {
        if (candidates.length >= LIMIT) break;
        const slice = uids.slice(i, i + CHUNK);
        const metas = await fetchStruct(conn, slice, (n) => process.stdout.write(`\r   struct ${Math.min(i + n, uids.length)}/${uids.length}   `));
        console.log('');
        for (const m of metas) {
          if (worker.classifySubject(m.subject) !== 'crdr') continue;
          if (SINCE) {
            const d = m.date ? new Date(m.date) : null;
            if (d && !isNaN(d) && d < SINCE) continue;
          }
          const good = (m.parts || []).filter(p =>
            p.size <= MAX_BYTES && !SKIP_NAME.test(p.filename)
          );
          const skippedParts = (m.parts || []).length - good.length;
          if (skippedParts) stats.skipFile += skippedParts;
          if (good.length) {
            candidates.push({ ...m, parts: good });
            stats.msgs++;
          }
        }
      }
      console.log(`   ${candidates.length} message(s) with fetchable CRDR parts (${stats.skipFile} part(s) skipped by name/size)`);

      // Strongest filter: skip messages whose credit notes are ALREADY in
      // the DB — the upload endpoint stamps imap_message_id/imap_uid on
      // every inserted CN, so this catches setup-import uploads that never
      // hit store_upload_log (the common case for these stores).
      if (candidates.length > 50) {
        const mids = [...new Set(candidates.map(c => c.messageId).filter(Boolean))];
        const uidsS = [...new Set(candidates.map(c => String(c.uid)))];
        const [cnRows] = await db.execute(
          `SELECT imap_message_id, imap_uid FROM credit_notes
           WHERE store_id = ? AND (imap_message_id IN (${mids.map(() => '?').join(',') || "''"}) OR imap_uid IN (${uidsS.map(() => '?').join(',') || "''"}))`,
          [STORE_ID, ...mids, ...uidsS]
        );
        const seenMsg = new Set(), seenUid = new Set();
        for (const r of cnRows) {
          if (r.imap_message_id) seenMsg.add(r.imap_message_id);
          if (r.imap_uid != null) seenUid.add(String(r.imap_uid));
        }
        const before = candidates.length;
        candidates = candidates.filter(c => !seenMsg.has(c.messageId) && !seenUid.has(String(c.uid)));
        console.log(`   ${before - candidates.length} already-imported message(s) skipped, ${candidates.length} to upload`);
      }

      // Secondary filter: drop messages the sync log shows cleanly
      // processed — keep failed rows and "different file" dup rows
      // (ROS-stub-blocked heals) or messages with no rows at all.
      if (candidates.length > 50) {
        const mids = candidates.map(c => c.messageId).filter(Boolean);
        const [logRows] = mids.length ? await db.execute(
          `SELECT message_id, status, detail FROM store_upload_log
           WHERE source_store_id = ? AND doc_type = 'crdr' AND message_id IN (${mids.map(() => '?').join(',')})`,
          [STORE_ID, ...mids]
        ) : [[]];
        const byMid = new Map();
        for (const r of logRows) {
          if (!byMid.has(r.message_id)) byMid.set(r.message_id, { keep: false, saw: false });
          const e = byMid.get(r.message_id);
          e.saw = true;
          if (r.status === 'failed') e.keep = true;
          // stub-blocked skip: "already exists from a different file/PDF"
          else if (/different file|different pdf/i.test(r.detail || '')) e.keep = true;
        }
        const before = candidates.length;
        candidates = candidates.filter(c => {
          const e = byMid.get(c.messageId);
          return !e || !e.saw || e.keep; // no rows -> new; else keep only flagged
        });
        console.log(`   ${before - candidates.length} cleanly-processed message(s) skipped, ${candidates.length} to upload`);
      }

      // pass 2: fetch small parts + upload, small pool
      let idx = 0;
      const workerFn = async () => {
        while (idx < candidates.length) {
          const c = candidates[idx++];
          for (const p of c.parts) {
            try {
              const buf = decodePart(await fetchPart(conn, c.uid, p.part), p.encoding);
              if (!buf || !buf.length) { stats.dup++; continue; }
              if (buf.slice(0, 5).toString() !== '%PDF-') {
                console.log(`   ${ICON.failed} FAILED   [CRDR] ${p.filename}  — not a PDF (bad decode?)`);
                stats.fail++;
                continue;
              }
              let r;
              try {
                r = await uploadCrdr({
                  buffer: buf, filename: p.filename, storeId: STORE_ID,
                  token, uid: c.uid, messageId: c.messageId || String(c.uid),
                });
              } catch (e) {
                if (!/401|session expired/i.test(String(e.message))) throw e;
                token = await worker.uploadTokenFor(setup);
                r = await uploadCrdr({
                  buffer: buf, filename: p.filename, storeId: STORE_ID,
                  token, uid: c.uid, messageId: c.messageId || String(c.uid),
                });
              }
              const date = c.date ? new Date(c.date).toISOString().slice(0, 10) : '';
              if (r?.__skipped) {
                stats.dup++;
                console.log(`   ${ICON.skipped} SKIPPED  [CRDR] ${p.filename}  (${date}) — ${String(r.detail || '').slice(0, 80)}`);
              } else {
                stats.up++;
                console.log(`   ${ICON.uploaded} UPLOADED [CRDR] ${p.filename}  (${date})`);
              }
            } catch (e) {
              stats.fail++;
              console.log(`   ${ICON.failed} FAILED   [CRDR] ${p.filename}  — ${String(e.message).slice(0, 100)}`);
            }
          }
          await sleep(80);
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, workerFn));
    } catch (e) {
      console.log(`   MAILBOX FAIL [${box}]: ${e.message}`);
    } finally {
      if (conn) await imap.end(conn);
    }
  };

  // All Mail first (covers most), then INBOX for legacy UIDs
  const boxes = [...byBox.keys()].sort((a, b) => (a.includes('All Mail') ? -1 : 1));
  // ensure All Mail exists even if only rfcIds/subject search
  if (!boxes.includes('[Gmail]/All Mail') && (rfcIds.length || true)) boxes.unshift('[Gmail]/All Mail');

  for (const box of boxes) {
    const uidSet = new Set(byBox.get(box) || []);
    await processBox(box, uidSet);
  }

  console.log(`\nDone [${STORE_ID}]. uploaded=${stats.up} duplicates=${stats.dup} failed=${stats.fail} partsSkipped=${stats.skipFile} notFound=${stats.miss} msgs=${stats.msgs}`);
  return stats;
};

const main = async () => {
  let storeIds;
  if (STORE_ARG === 'all') {
    const [rows] = await db.execute(
      `SELECT DISTINCT store_id FROM credit_notes
       WHERE reason='ROS RECEIPT' AND JSON_LENGTH(COALESCE(items,'[]'))=0 ORDER BY store_id`
    );
    storeIds = rows.map((r) => r.store_id);
    console.log(`'all' -> ${storeIds.length} store(s) with ROS stubs: ${storeIds.join(', ')}`);
  } else {
    storeIds = String(STORE_ARG).split(',').map((s) => Number(s.trim())).filter(Boolean);
  }
  for (const id of storeIds) {
    try { await runStore(id); }
    catch (e) { console.log(`store ${id}: FATAL ${e.message}`); }
  }
  process.exit(0);
};

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
