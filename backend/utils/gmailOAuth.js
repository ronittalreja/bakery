// Gmail OAuth2 helpers for the Store Setup bulk importer.
// Requires env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// Redirect URI defaults to the production backend callback; override with
// GOOGLE_REDIRECT_URI for local dev.

const { google } = require('googleapis');
const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./jwtSecret');

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];

const getRedirectUri = () =>
  process.env.GOOGLE_REDIRECT_URI ||
  'https://bakery-backend-e92k.onrender.com/api/store-setup/oauth/callback';

const getOAuth2Client = () => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured');
  }
  return new OAuth2Client(clientId, clientSecret, getRedirectUri());
};

// State param carries the setup id, signed so the public callback can't be forged.
const signOAuthState = (setupId) =>
  jwt.sign({ sid: setupId, purpose: 'gmail-oauth' }, getJwtSecret(), { expiresIn: '30m' });

const verifyOAuthState = (state) => {
  const decoded = jwt.verify(state, getJwtSecret());
  if (decoded.purpose !== 'gmail-oauth') throw new Error('bad state');
  return decoded.sid;
};

const buildAuthUrl = (setupId) => {
  const client = getOAuth2Client();
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // force refresh_token every time
    scope: SCOPES,
    state: signOAuthState(setupId),
  });
};

// Exchange the callback code for tokens; returns { refresh_token, email }.
const exchangeCode = async (code) => {
  const client = getOAuth2Client();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error('Google did not return a refresh token — revoke app access and retry');
  }
  client.setCredentials(tokens);
  // Identify which Gmail account was authorized
  const gmail = google.gmail({ version: 'v1', auth: client });
  const profile = await gmail.users.getProfile({ userId: 'me' }).catch(() => null);
  return {
    refresh_token: tokens.refresh_token,
    email: profile?.data?.emailAddress || null,
  };
};

// Build an authorized OAuth2 client for a stored refresh token.
const clientForRefreshToken = (refreshToken) => {
  const client = getOAuth2Client();
  client.setCredentials({ refresh_token: refreshToken });
  return client;
};

module.exports = {
  SCOPES,
  getRedirectUri,
  buildAuthUrl,
  verifyOAuthState,
  exchangeCode,
  clientForRefreshToken,
};
