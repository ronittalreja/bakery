// IMAP client for store Gmail mailboxes authenticated with an app password.
// Used by the store-setup worker and the ongoing email sync: search a
// date/sender window, fetch message metadata (subject + has-PDF), and fetch
// a full message's PDF attachments.
//
// All functions take a connected Imap instance from connect().

const Imap = require('imap');
const { simpleParser } = require('mailparser');

const IMAP_HOST = 'imap.gmail.com';
const IMAP_PORT = 993;

const connect = (user, pass) =>
  new Promise((resolve, reject) => {
    const cleanPass = String(pass || '').replace(/\s+/g, '');
    const imap = new Imap({
      user,
      password: cleanPass,
      host: IMAP_HOST,
      port: IMAP_PORT,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      connTimeout: 60000,
      authTimeout: 60000,
    });
    imap.once('ready', () => resolve(imap));
    imap.once('error', (err) => {
      // Gmail's auth failures carry the real reason in the server response —
      // surface it so "Invalid credentials" isn't all we see.
      const detail = err?.responseText || err?.execResp || err?.source || '';
      const enriched = new Error(detail ? `${err.message} [${detail}]` : err.message);
      enriched.cause = err;
      reject(enriched);
    });
    imap.connect();
  });

const openInbox = (imap) =>
  new Promise((resolve, reject) => {
    imap.openBox('INBOX', false, (err, box) => (err ? reject(err) : resolve(box)));
  });

// Gmail's "All Mail" folder contains every message in the account —
// including archived mail and anything filed under labels that never lands
// in INBOX. INBOX-only searches silently miss those.
const GMAIL_ALL_MAIL = '[Gmail]/All Mail';

const openMailbox = (imap, name) =>
  new Promise((resolve, reject) => {
    imap.openBox(name, false, (err, box) => (err ? reject(err) : resolve(box)));
  });

// Open the widest folder available. Returns the box; callers that persist
// UIDs must also persist the folder name (UIDs are folder-scoped).
const openAllMail = async (imap) => {
  try {
    return { name: GMAIL_ALL_MAIL, box: await openMailbox(imap, GMAIL_ALL_MAIL) };
  } catch {
    return { name: 'INBOX', box: await openInbox(imap) };
  }
};

const end = (imap) =>
  new Promise((resolve) => {
    if (!imap || !imap.state || imap.state === 'disconnected') return resolve();
    imap.once('end', resolve);
    try { imap.end(); } catch { resolve(); }
    setTimeout(resolve, 3000).unref?.();
  });

// Verify credentials with a real login — used by the setup endpoint so a bad
// app password fails fast instead of silently breaking the import later.
const testLogin = async (user, pass) => {
  let imap;
  try {
    imap = await connect(user, pass);
    await openInbox(imap);
    return true;
  } finally {
    if (imap) await end(imap);
  }
};

// Build IMAP search criteria. senders: array of addresses (OR'd) or null/[]
// for all mail. since/before: {y,m,d} or Date — day granularity.
const buildCriteria = ({ senders, since, before }) => {
  const crit = [];
  const list = (Array.isArray(senders) ? senders : []).map((s) => String(s).trim()).filter(Boolean);
  if (list.length === 1) crit.push(['FROM', list[0]]);
  else if (list.length > 1) {
    let from = ['FROM', list[0]];
    for (const s of list.slice(1)) from = ['OR', from, ['FROM', s]];
    crit.push(from);
  }
  const toImapDate = (d) => {
    if (d instanceof Date) return d;
    // noon UTC so the day can't shift across timezones
    return new Date(Date.UTC(d.y, d.m - 1, d.d, 12));
  };
  if (since) crit.push(['SINCE', toImapDate(since)]);
  if (before) crit.push(['BEFORE', toImapDate(before)]);
  return crit.length ? crit : ['ALL'];
};

const searchUids = (imap, criteria) =>
  guard(imap, new Promise((resolve, reject) => {
    imap.search(criteria, (err, uids) => (err ? reject(err) : resolve(uids || [])));
  }));

// Parse an unfolded RFC822 header block into a lowercase-key map.
const parseHeaders = (text) => {
  const headers = {};
  const lines = String(text || '').split(/\r?\n/);
  let key = null;
  for (const line of lines) {
    if (/^\s/.test(line) && key) {
      headers[key] += ' ' + line.trim();
      continue;
    }
    const i = line.indexOf(':');
    if (i <= 0) continue;
    key = line.slice(0, i).trim().toLowerCase();
    headers[key] = line.slice(i + 1).trim();
  }
  return headers;
};

// BODYSTRUCTURE is a nested array tree; a PDF part shows up as subtype 'pdf'
// or a filename param ending .pdf. JSON scan is crude but effective — the
// processing stage re-validates mimeType anyway.
const structHasPdf = (struct) => /\bpdf\b|\.pdf/i.test(JSON.stringify(struct || ''));

const FETCH_TIMEOUT_MS = 120000;

// Reject all in-flight ops when the connection dies — without this a dropped
// socket leaves fetch promises pending forever and the worker hangs.
const trackPending = (imap) => {
  if (imap.__pending) return;
  imap.__pending = new Set();
  const failAll = (err) => {
    for (const reject of imap.__pending) reject(err);
    imap.__pending.clear();
  };
  imap.once('error', failAll);
  imap.once('end', () => failAll(new Error('IMAP connection closed')));
  imap.once('close', () => failAll(new Error('IMAP connection closed')));
};

const guard = (imap, promise) => {
  trackPending(imap);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      imap.__pending.delete(reject);
      reject(new Error('IMAP fetch timed out'));
    }, FETCH_TIMEOUT_MS);
    const done = (fn, val) => { clearTimeout(timer); imap.__pending.delete(reject); fn(val); };
    imap.__pending.add(reject);
    promise.then((v) => done(resolve, v), (e) => done(reject, e));
  });
};

const FETCH_HEADERS = 'HEADER.FIELDS (SUBJECT FROM DATE MESSAGE-ID)';

// Fetch metadata for a list of UIDs (chunked — huge lists would blow the
// connection). Returns [{ uid, subject, from, date, messageId, hasPdf }].
const fetchMeta = async (imap, uids, { chunk = 200, onProgress } = {}) => {
  const out = [];
  for (let i = 0; i < uids.length; i += chunk) {
    const slice = uids.slice(i, i + chunk);
    const batch = await guard(imap, new Promise((resolve, reject) => {
      const results = [];
      const fetch = imap.fetch(slice, { bodies: [FETCH_HEADERS], struct: true });
      fetch.on('message', (msg) => {
        let headerText = '';
        let attrs = {};
        msg.on('body', (stream) => {
          stream.on('data', (d) => { headerText += d.toString('utf8'); });
        });
        msg.once('attributes', (a) => { attrs = a || {}; });
        msg.once('end', () => {
          const h = parseHeaders(headerText);
          results.push({
            uid: attrs.uid,
            subject: h.subject || '',
            from: h.from || '',
            date: h.date || '',
            messageId: h['message-id'] || '',
            hasPdf: structHasPdf(attrs.struct),
          });
        });
      });
      fetch.once('error', reject);
      fetch.once('end', () => resolve(results));
    }));
    out.push(...batch);
    if (onProgress) onProgress(out.length, uids.length);
  }
  return out;
};

// Fetch one full message by UID and parse it. Returns
// { subject, messageId, date, attachments: [{ filename, contentType, data }] }.
const fetchMessage = (imap, uid) =>
  guard(imap, new Promise((resolve, reject) => {
    let raw = '';
    const fetch = imap.fetch(String(uid), { bodies: [''] });
    fetch.on('message', (msg) => {
      msg.on('body', (stream) => {
        stream.on('data', (d) => { raw += d.toString('binary'); });
      });
    });
    fetch.once('error', reject);
    fetch.once('end', async () => {
      try {
        const parsed = await simpleParser(Buffer.from(raw, 'binary'));
        const attachments = (parsed.attachments || [])
          .filter((a) => a && (/pdf/i.test(a.contentType || '') || /\.pdf$/i.test(a.filename || '')))
          .map((a) => {
            // mailparser can hand back content as a binary string, a Buffer,
            // or (for odd MIME parts) something else entirely — normalize to
            // a Buffer so downstream code never sees a null/stream/odd type.
            let data = a.content;
            if (data == null) data = Buffer.alloc(0);
            else if (typeof data === 'string') data = Buffer.from(data, 'binary');
            else if (!Buffer.isBuffer(data)) {
              try { data = Buffer.from(data); } catch { data = Buffer.alloc(0); }
            }
            return {
              filename: a.filename ? String(a.filename) : 'attachment.pdf',
              contentType: a.contentType || 'application/pdf',
              data,
            };
          });
        resolve({
          subject: parsed.subject || '',
          messageId: parsed.messageId || `uid:${uid}`,
          date: parsed.date || null,
          attachments,
        });
      } catch (err) {
        reject(err);
      }
    });
  }));

// Find a message UID by its RFC Message-ID header — fallback lookup when
// the stored UID is stale (e.g. mailbox rebuilt). Returns uid or null.
const findUidByMessageId = async (imap, rfcId) => {
  const raw = String(rfcId || '').trim();
  if (!raw) return null;
  const variants = raw.startsWith('<') ? [raw, raw.slice(1, -1)] : [raw, `<${raw}>`];
  for (const v of variants) {
    try {
      const uids = await searchUids(imap, [['HEADER', 'MESSAGE-ID', v]]);
      if (uids.length) return uids[0];
    } catch { /* try next variant */ }
  }
  return null;
};

module.exports = {
  connect,
  openInbox,
  openMailbox,
  openAllMail,
  GMAIL_ALL_MAIL,
  end,
  testLogin,
  buildCriteria,
  searchUids,
  fetchMeta,
  fetchMessage,
  findUidByMessageId,
};
