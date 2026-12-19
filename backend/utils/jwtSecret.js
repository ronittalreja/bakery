// Single source of truth for the JWT signing secret.
// Fails closed in production: a missing JWT_SECRET must never silently fall
// back to a guessable value, or anyone could forge super_admin tokens.
const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET is not set — refusing to start/sign tokens in production');
  }
  console.warn('[jwt] JWT_SECRET not set — using insecure dev fallback');
  return 'dev_only_insecure_secret';
};

module.exports = { getJwtSecret };
