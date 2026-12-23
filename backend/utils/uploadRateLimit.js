const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// Upload/parse endpoints accept up to 10MB PDFs and trigger Cloudinary +
// worker parsing + DB inserts — an abusive or buggy client could spam them.
// Keyed per user (req.user is populated by authMiddleware before these routes).
// Default 6000/hour leaves headroom for 3000-file bulk imports + retries;
// override with UPLOAD_RATE_LIMIT_MAX.
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: parseInt(process.env.UPLOAD_RATE_LIMIT_MAX || '6000', 10),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user?.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip)),
  message: { success: false, error: 'Too many uploads — try again later' },
});

module.exports = { uploadLimiter };
