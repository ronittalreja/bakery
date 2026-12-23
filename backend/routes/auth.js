// File: backend/routes/auth.js
const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const User = require("../models/User");
const db = require("../config/database");
const { auth } = require("../middleware/auth");
const { getJwtSecret } = require("../utils/jwtSecret");

// Developer (super_admin) accounts manage the app itself — these endpoints
// are only usable by an existing developer credential.
const requireDeveloper = (req, res, next) => {
  const role = req.user?.role;
  if (role !== "super_admin" && role !== "admin") {
    return res.status(403).json({ success: false, error: "Developer access required" });
  }
  next();
};

// PIN unlock for trusted devices (set APP_PIN env to change)
const APP_PIN = process.env.APP_PIN || "123456";
const DEVICE_TOKEN_TTL_DAYS = 365;

const hashDeviceToken = (t) =>
  crypto.createHash("sha256").update(String(t)).digest("hex");

const ensureDeviceTokensTable = async () => {
  await db.execute(`CREATE TABLE IF NOT EXISTS device_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_username (username),
    INDEX idx_hash (token_hash)
  )`);
};

router.post("/login", async (req, res) => {
  const { username, password, pin, deviceToken } = req.body;
  try {
    if (!username) {
      return res.status(400).json({ success: false, error: "Store ID is required" });
    }
    const user = await User.findByUsername(username);
    if (!user || user.username === 'demo') {
      return res.status(401).json({ success: false, error: "Invalid credentials" });
    }

    let newDeviceToken = null;

    if (password) {
      // First login on this device: store ID + real password.
      // On success, issue a device token valid for 1 year.
      if (!(await bcrypt.compare(password, user.password))) {
        return res.status(401).json({ success: false, error: "Invalid credentials" });
      }
      await ensureDeviceTokensTable();
      await db.execute(
        "DELETE FROM device_tokens WHERE username = ? AND expires_at <= NOW()",
        [username]
      );
      newDeviceToken = crypto.randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + DEVICE_TOKEN_TTL_DAYS * 864e5);
      await db.execute(
        "INSERT INTO device_tokens (username, token_hash, expires_at) VALUES (?, ?, ?)",
        [username, hashDeviceToken(newDeviceToken), expiresAt]
      );
    } else if (pin && deviceToken) {
      // Trusted-device login: PIN + the device token issued at first login.
      if (pin !== APP_PIN) {
        return res.status(401).json({ success: false, error: "Invalid PIN" });
      }
      await ensureDeviceTokensTable();
      const [rows] = await db.execute(
        "SELECT id FROM device_tokens WHERE username = ? AND token_hash = ? AND expires_at > NOW() LIMIT 1",
        [username, hashDeviceToken(deviceToken)]
      );
      if (!rows.length) {
        return res.status(401).json({
          success: false,
          error: "Device not recognized — sign in with password once",
        });
      }
    } else {
      return res.status(400).json({ success: false, error: "Store ID and password are required" });
    }

    // Store on/off switch — credentials are valid but the store is disabled.
    // Fails open on lookup errors so a DB blip can't block all logins.
    if (user.store_id) {
      try {
        const { isStoreActive } = require('../utils/storeStatus');
        if (!(await isStoreActive(user.store_id))) {
          return res.status(403).json({
            success: false,
            error: "This store is currently inactive — contact your administrator",
          });
        }
      } catch (e) {
        console.error("Store status check error:", e.message);
      }
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      getJwtSecret(),
      { expiresIn: "365d" } // 1 year for persistent sessions
    );
    res.json({
      success: true,
      token,
      role: user.role,
      ...(newDeviceToken ? { deviceToken: newDeviceToken } : {}),
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

// Sessions reset daily at midnight IST — a token issued on a previous
// IST calendar day is rejected even though its 365d expiry hasn't hit.
const istDayKey = (d) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);

router.get("/validate", (req, res) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({ success: false, error: "No token provided" });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (
      decoded.iat &&
      istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())
    ) {
      return res.status(401).json({ success: false, error: "Session expired — please sign in again" });
    }
    res.json({ success: true, id: decoded.id, username: decoded.username, role: decoded.role });
  } catch (err) {
    console.error("Token validation error:", err);
    res.status(401).json({ success: false, error: "Invalid token" });
  }
});

// ---- Developer account management (super_admin only) ----

router.get("/developers", auth, requireDeveloper, async (req, res) => {
  try {
    const [rows] = await db.execute(
      "SELECT id, username, role, created_at FROM users WHERE role IN ('super_admin', 'admin') ORDER BY id"
    );
    res.json({ success: true, developers: rows });
  } catch (err) {
    console.error("List developers error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

router.post("/developers", auth, requireDeveloper, async (req, res) => {
  const { username, password } = req.body;
  try {
    if (!username || !password) {
      return res.status(400).json({ success: false, error: "Username and password are required" });
    }
    const existing = await User.findByUsername(username);
    if (existing) {
      return res.status(409).json({ success: false, error: "Username already exists" });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await db.execute(
      "INSERT INTO users (username, password, role) VALUES (?, ?, 'super_admin')",
      [username, hashedPassword]
    );
    res.json({ success: true, id: result.insertId });
  } catch (err) {
    console.error("Create developer error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

router.put("/developers/:id", auth, requireDeveloper, async (req, res) => {
  const { username, password } = req.body;
  const id = parseInt(req.params.id, 10);
  try {
    const [rows] = await db.execute(
      "SELECT id, username, role FROM users WHERE id = ? AND role IN ('super_admin', 'admin')",
      [id]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: "Developer not found" });
    }
    if (username) {
      const clash = await User.findByUsername(username);
      if (clash && clash.id !== id) {
        return res.status(409).json({ success: false, error: "Username already exists" });
      }
      await db.execute("UPDATE users SET username = ? WHERE id = ?", [username, id]);
    }
    if (password) {
      const hashedPassword = await bcrypt.hash(password, 10);
      await db.execute("UPDATE users SET password = ? WHERE id = ?", [hashedPassword, id]);
    }
    res.json({ success: true });
  } catch (err) {
    console.error("Update developer error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

router.delete("/developers/:id", auth, requireDeveloper, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    if (req.user?.id === id) {
      return res.status(400).json({ success: false, error: "You cannot delete your own account" });
    }
    const [rows] = await db.execute(
      "SELECT id FROM users WHERE id = ? AND role IN ('super_admin', 'admin')",
      [id]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: "Developer not found" });
    }
    const [countRows] = await db.execute(
      "SELECT COUNT(*) AS c FROM users WHERE role IN ('super_admin', 'admin')"
    );
    if (countRows[0].c <= 1) {
      return res.status(400).json({ success: false, error: "Cannot delete the last developer account" });
    }
    await db.execute("DELETE FROM users WHERE id = ?", [id]);
    res.json({ success: true });
  } catch (err) {
    console.error("Delete developer error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

module.exports = router;