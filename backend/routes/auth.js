// File: backend/routes/auth.js
const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const User = require("../models/User");
const db = require("../config/database");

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

// Initialize demo user
router.post("/init-demo", async (req, res) => {
  try {
    await User.createDemoUser();
    res.json({ success: true, message: "Demo user initialized" });
  } catch (err) {
    console.error("Demo user initialization error:", err);
    res.status(500).json({ success: false, error: "Failed to initialize demo user" });
  }
});

router.post("/login", async (req, res) => {
  const { username, password, pin, deviceToken } = req.body;
  try {
    if (!username) {
      return res.status(400).json({ success: false, error: "Store ID is required" });
    }
    const user = await User.findByUsername(username);
    if (!user) {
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

    const isDemo = user.username === 'demo';
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, isDemo },
      process.env.JWT_SECRET || "your_jwt_secret",
      { expiresIn: "365d" } // 1 year for persistent sessions
    );
    res.json({
      success: true,
      token,
      role: user.role,
      isDemo,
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
    const decoded = jwt.verify(token, process.env.JWT_SECRET || "your_jwt_secret");
    if (
      decoded.iat &&
      istDayKey(new Date(decoded.iat * 1000)) !== istDayKey(new Date())
    ) {
      return res.status(401).json({ success: false, error: "Session expired — please sign in again" });
    }
    res.json({ success: true, id: decoded.id, username: decoded.username, role: decoded.role, isDemo: decoded.isDemo || false });
  } catch (err) {
    console.error("Token validation error:", err);
    res.status(401).json({ success: false, error: "Invalid token" });
  }
});

router.put("/staff/password", async (req, res) => {
  const { newPassword } = req.body;
  try {
    if (!newPassword) {
      return res.status(400).json({ success: false, error: "New password is required" });
    }
    await User.updatePassword("R3309", newPassword);
    res.json({ success: true, message: "Staff password updated" });
  } catch (err) {
    console.error("Password update error:", err);
    res.status(500).json({ success: false, error: "Failed to update password" });
  }
});

module.exports = router;