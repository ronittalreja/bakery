// Transactional email via Gmail SMTP (free — needs an app password).
// Env: EMAIL_USER (Gmail address), EMAIL_PASS (16-char app password),
//      EMAIL_RECIPIENTS (comma-separated).
// No-ops with a warning when not configured so jobs never crash on it.

const nodemailer = require('nodemailer');
const logger = require('./logger').createLogger('mailer');

const isConfigured = () =>
  !!(process.env.EMAIL_USER && process.env.EMAIL_PASS && process.env.EMAIL_RECIPIENTS);

let transporter = null;
const getTransporter = () => {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    });
  }
  return transporter;
};

const recipients = () =>
  String(process.env.EMAIL_RECIPIENTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const sendMail = async ({ subject, text, html }) => {
  if (!isConfigured()) {
    logger.warn('[mailer] not configured (EMAIL_USER/EMAIL_PASS/EMAIL_RECIPIENTS) — skipping email');
    return false;
  }
  await getTransporter().sendMail({
    from: `"Bakery Sync" <${process.env.EMAIL_USER}>`,
    to: recipients(),
    subject,
    text,
    html,
  });
  return true;
};

module.exports = { sendMail, isConfigured };
