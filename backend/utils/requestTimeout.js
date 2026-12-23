// File: backend/utils/requestTimeout.js
// Per-route request timeout. Node's http server already kills sockets at
// ~300s (requestTimeout default) but with a bare socket hangup — this
// middleware answers with a clean JSON 503 first so clients see a real
// error instead of a hung request.
//
// Usage: router.post('/upload', requestTimeout(280000), upload.single('file'), handler)
const requestTimeout = (ms = 280000, message = 'Request timed out — the operation took too long') => {
  return (req, res, next) => {
    req.setTimeout(ms, () => {
      if (!res.headersSent) {
        res.setHeader('Connection', 'close');
        res.status(503).json({ success: false, error: message });
      }
      // Flush the response, then drop the socket so a stuck handler
      // can't keep writing to a dead request.
      res.on('finish', () => req.destroy());
      if (res.writableEnded) req.destroy();
    });
    next();
  };
};

module.exports = { requestTimeout };
