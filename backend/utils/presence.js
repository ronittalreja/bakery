// File: backend/utils/presence.js
// DB-backed live-presence tracker. Each authenticated client sends a
// heartbeat (POST /api/presence/heartbeat) every ~30s; rows older than
// LIVE_WINDOW_MS are treated as offline. One row per (user, device) so a
// store can have multiple live devices.
//
// Backed by the presence_sessions table so it works correctly under
// cluster mode (heartbeats land on random workers) and survives restarts.

const db = require('../config/database');

const LIVE_WINDOW_MS = 90 * 1000; // ~3 missed heartbeats

const sessionKey = (userId, deviceKey) => `${userId}:${deviceKey || 'default'}`;

const heartbeat = async ({ userId, username, role, storeId, deviceKey, label }) => {
  const now = Date.now();
  await db.execute(
    `INSERT INTO presence_sessions
       (session_key, user_id, username, role, store_id, device_key, label, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       username = VALUES(username),
       role = VALUES(role),
       store_id = VALUES(store_id),
       label = VALUES(label),
       last_seen = VALUES(last_seen)`,
    [
      sessionKey(userId, deviceKey),
      userId,
      username || null,
      role || null,
      storeId || null,
      deviceKey || null,
      label || null,
      now,
    ]
  );
};

const leave = async (userId, deviceKey) => {
  if (deviceKey) {
    await db.execute('DELETE FROM presence_sessions WHERE session_key = ?', [
      sessionKey(userId, deviceKey),
    ]);
  } else {
    await db.execute('DELETE FROM presence_sessions WHERE user_id = ?', [userId]);
  }
};

// Returns live sessions grouped for the admin view.
// storeNames: Map<storeId, {store_code, store_name}>
const getLive = async (storeNames = new Map()) => {
  const cutoff = Date.now() - LIVE_WINDOW_MS;
  const [rows] = await db.execute(
    'SELECT * FROM presence_sessions WHERE last_seen >= ? ORDER BY last_seen DESC',
    [cutoff]
  );

  // Opportunistic cleanup of dead rows (runs on each admin poll ~30s)
  db.execute('DELETE FROM presence_sessions WHERE last_seen < ?', [cutoff - LIVE_WINDOW_MS])
    .catch(() => {});

  const byStore = new Map();
  const users = new Set();
  for (const s of rows) {
    users.add(s.user_id);
    const sid = s.store_id || 0;
    if (!byStore.has(sid)) byStore.set(sid, []);
    byStore.get(sid).push({
      username: s.username,
      role: s.role,
      device: s.label || 'Unknown device',
      lastSeen: Number(s.last_seen),
    });
  }

  const stores = [...byStore.entries()]
    .map(([storeId, devices]) => {
      const info = storeId ? storeNames.get(storeId) : null;
      devices.sort((a, b) => String(a.username).localeCompare(String(b.username)));
      return {
        store_id: storeId || null,
        store_code: info?.store_code || null,
        store_name: info?.store_name || (storeId ? `Store #${storeId}` : 'No store'),
        device_count: devices.length,
        devices,
      };
    })
    .sort((a, b) => b.device_count - a.device_count);

  return {
    total_devices: rows.length,
    total_users: users.size,
    total_stores: stores.length,
    window_seconds: LIVE_WINDOW_MS / 1000,
    stores,
  };
};

module.exports = { heartbeat, leave, getLive, LIVE_WINDOW_MS };
