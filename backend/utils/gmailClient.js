// Thin Gmail API wrapper for the Store Setup importer.
// All calls go through withRetry(): exponential backoff on 429/403-quota/5xx,
// honoring Retry-After. A global cooldown timestamp prevents stampedes when
// Gmail starts throttling — important when several stores import at once.

const { google } = require('googleapis');

let gmailService = null;
let currentRefreshToken = null;

// Rate-limit state shared across all setups in this process
let cooldownUntil = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isQuotaError = (err) => {
  const status = err?.code || err?.response?.status;
  const reason = err?.errors?.[0]?.reason || err?.response?.data?.error?.errors?.[0]?.reason;
  if (status === 429) return true;
  if (status === 403 && (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || reason === 'quotaExceeded')) return true;
  if (status === 401) return false; // auth problem, not quota — handled separately
  return status >= 500;
};

const getService = (refreshToken) => {
  if (!gmailService || currentRefreshToken !== refreshToken) {
    const { clientForRefreshToken } = require('./gmailOAuth');
    const auth = clientForRefreshToken(refreshToken);
    gmailService = google.gmail({ version: 'v1', auth });
    currentRefreshToken = refreshToken;
  }
  return gmailService;
};

// Rebuild the service (e.g. after token refresh invalidates it)
const resetService = () => { gmailService = null; };

const withRetry = async (fn, { maxAttempts = 6, label = 'gmail' } = {}) => {
  let attempt = 0;
  for (;;) {
    const wait = cooldownUntil - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } catch (err) {
      const status = err?.code || err?.response?.status;
      if (status === 401) {
        resetService();
        throw err; // caller should refresh credentials / mark setup failed
      }
      attempt++;
      if (attempt >= maxAttempts || !isQuotaError(err)) {
        throw err;
      }
      const retryAfter = parseInt(err?.response?.headers?.['retry-after'] || '0', 10);
      const backoff = retryAfter > 0 ? retryAfter * 1000 : Math.min(30000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 500);
      cooldownUntil = Date.now() + backoff;
      console.warn(`[gmail] ${label} throttled (${status}), backing off ${Math.round(backoff / 1000)}s (attempt ${attempt}/${maxAttempts})`);
      await sleep(backoff);
    }
  }
};

// List ALL message ids matching a Gmail query (paginated).
const listMessageIds = async (refreshToken, query) => {
  const gmail = getService(refreshToken);
  const ids = [];
  let pageToken = null;
  do {
    const res = await withRetry(() =>
      gmail.users.messages.list({ userId: 'me', q: query, maxResults: 500, pageToken: pageToken || undefined })
        .then((r) => r.data),
      { label: 'messages.list' }
    );
    for (const m of res.messages || []) ids.push(m.id);
    pageToken = res.nextPageToken || null;
  } while (pageToken);
  return ids;
};

// Fetch only headers (Subject) — used by the counting/classification pass.
const getMessageSubject = async (refreshToken, messageId) => {
  const gmail = getService(refreshToken);
  const res = await withRetry(() =>
    gmail.users.messages.get({
      userId: 'me',
      id: messageId,
      format: 'metadata',
      metadataHeaders: ['Subject', 'From', 'Date'],
    }).then((r) => r.data),
    { label: 'messages.get(metadata)' }
  );
  const headers = res.payload?.headers || [];
  const get = (n) => headers.find((h) => h?.name?.toLowerCase() === n.toLowerCase())?.value || '';
  return { subject: get('Subject'), from: get('From'), date: get('Date') };
};

// Fetch full message (needed for attachmentIds).
const getMessageFull = async (refreshToken, messageId) => {
  const gmail = getService(refreshToken);
  const res = await withRetry(() =>
    gmail.users.messages.get({ userId: 'me', id: messageId, format: 'full' })
      .then((r) => r.data),
    { label: 'messages.get(full)' }
  );
  return res;
};

// Download an attachment; returns { data: Buffer, mimeType }.
const getAttachment = async (refreshToken, messageId, attachmentId) => {
  const gmail = getService(refreshToken);
  const res = await withRetry(() =>
    gmail.users.messages.attachments.get({ userId: 'me', messageId, id: attachmentId })
      .then((r) => r.data),
    { label: 'attachments.get' }
  );
  return {
    data: Buffer.from(res.data || '', 'base64url'),
    mimeType: res.mimeType || 'application/pdf',
    size: res.size || 0,
  };
};

module.exports = {
  listMessageIds,
  getMessageSubject,
  getMessageFull,
  getAttachment,
  resetService,
};
