'use strict';
require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const twilio = require('twilio');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');

const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
const smsConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_VERIFY_SERVICE_SID);
const smsClient = smsConfigured ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN) : null;

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET must be set to a random value of at least 32 characters.');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required. Configure PostgreSQL in your .env file.');
  process.exit(1);
}

app.disable('x-powered-by');
app.set('trust proxy', isProduction ? 1 : false);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], frameSrc: ["'self'", 'https://www.youtube-nocookie.com'], styleSrc: ["'self'", "'unsafe-inline'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], objectSrc: ["'none'"], upgradeInsecureRequests: isProduction ? [] : null } } }));
app.use(express.json({ limit: '10kb' }));
app.use(session({
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  name: 'quantx.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: isProduction, sameSite: 'strict', maxAge: 1000 * 60 * 60 * 24 * 14 }
}));

const startOtpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 3, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many OTP requests. Please wait 15 minutes and try again.' } });
const verifyOtpLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many verification attempts. Please request a new OTP later.' } });
const verifyService = () => smsClient.verify.v2.services(process.env.TWILIO_VERIFY_SERVICE_SID);

function normalizePhone(value) {
  let phone = String(value || '').trim().replace(/[\s()-]/g, '');
  if (/^\d{10}$/.test(phone)) phone = '+91' + phone;
  else if (/^91\d{10}$/.test(phone)) phone = '+' + phone;
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null;
  return phone;
}
function cleanText(value, max) { return String(value || '').trim().replace(/\s+/g, ' ').slice(0, max); }
function requireStudent(req, res, next) {
  if (!req.session.studentId) return res.status(401).json({ error: 'Please verify your mobile number to continue.' });
  next();
}
function apiNoStore(req, res, next) { res.set('Cache-Control', 'no-store'); next(); }
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && origin) {
    try { if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Request origin is not allowed.' }); }
    catch (_) { return res.status(403).json({ error: 'Invalid request origin.' }); }
  }
  next();
}, apiNoStore);

app.get('/api/public-config', (req, res) => {
  const channelUrlRaw = String(process.env.YOUTUBE_CHANNEL_URL || '').trim();
  let channelUrl = '';
  if (channelUrlRaw) {
    try {
      const parsed = new URL(channelUrlRaw);
      if (parsed.protocol === 'https:' && ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(parsed.hostname)) channelUrl = parsed.toString();
    } catch (_) { /* Ignore invalid public channel URLs. */ }
  }
  const channelId = String(process.env.YOUTUBE_CHANNEL_ID || '').trim();
  const configuredPlaylist = String(process.env.YOUTUBE_UPLOADS_PLAYLIST_ID || '').trim();
  const playlistId = /^[A-Za-z0-9_-]{10,100}$/.test(configuredPlaylist)
    ? configuredPlaylist
    : (/^UC[A-Za-z0-9_-]{22}$/.test(channelId) ? `UU${channelId.slice(2)}` : '');
  res.json({ youtube: { channelUrl, playlistId } });
});

app.get('/api/auth/me', async (req, res) => {
  if (!req.session.studentId) return res.json({ authenticated: false });
  try {
    const result = await pool.query('SELECT id, full_name, email, phone, created_at FROM students WHERE id = $1 AND phone_verified_at IS NOT NULL', [req.session.studentId]);
    if (!result.rowCount) { req.session.destroy(() => {}); return res.json({ authenticated: false }); }
    res.json({ authenticated: true, student: result.rows[0] });
  } catch (error) { console.error('Session lookup failed:', error); res.status(500).json({ error: 'Unable to load your student account.' }); }
});

app.post('/api/auth/start', startOtpLimiter, async (req, res) => {
  const fullName = cleanText(req.body.name, 80);
  const email = cleanText(req.body.email, 254).toLowerCase();
  const phone = normalizePhone(req.body.phone);
  if (fullName.length < 2) return res.status(400).json({ error: 'Please enter your full name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (!phone) return res.status(400).json({ error: 'Enter a valid mobile number with country code, such as +91 9876543210.' });
  if (!smsConfigured) return res.status(503).json({ error: 'SMS service is not configured yet. The academy administrator must add the Twilio Verify credentials on the server.' });
  try {
    const existing = await pool.query('SELECT id FROM students WHERE email = $1 AND phone <> $2', [email, phone]);
    if (existing.rowCount) return res.status(409).json({ error: 'This email is already linked to another student mobile number. Contact academy support.' });
    await verifyService().verifications.create({ to: phone, channel: 'sms' });
    req.session.pendingRegistration = { fullName, email, phone, startedAt: Date.now() };
    req.session.save(error => {
      if (error) { console.error('Session save failed:', error); return res.status(500).json({ error: 'Could not start verification. Please try again.' }); }
      res.json({ ok: true, phone: phone.replace(/(\+\d{2,3})\d+(\d{2})$/, '$1••••••$2'), message: 'A verification code has been sent by SMS.' });
    });
  } catch (error) {
    console.error('SMS OTP start failed:', error.message);
    const message = error.code === 60200 ? 'The mobile number format was rejected. Check the country code.' : 'We could not send an SMS right now. Check the number and try again later.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/auth/verify', verifyOtpLimiter, async (req, res) => {
  const pending = req.session.pendingRegistration;
  const code = String(req.body.code || '').trim();
  if (!pending) return res.status(400).json({ error: 'Your verification session expired. Please enter your details again.' });
  if (Date.now() - pending.startedAt > 10 * 60 * 1000) { delete req.session.pendingRegistration; return res.status(400).json({ error: 'This verification session expired. Please request a new OTP.' }); }
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the 6-digit OTP sent to your mobile.' });
  if (!smsConfigured) return res.status(503).json({ error: 'SMS service is not configured on the server.' });
  try {
    const check = await verifyService().verificationChecks.create({ to: pending.phone, code });
    if (check.status !== 'approved') return res.status(400).json({ error: 'That OTP is not valid or has expired. Check it or request a new one.' });
    const result = await pool.query(
      `INSERT INTO students (full_name, email, phone, phone_verified_at, last_login_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (phone) DO UPDATE SET full_name = EXCLUDED.full_name, email = EXCLUDED.email, phone_verified_at = NOW(), last_login_at = NOW()
       RETURNING id, full_name, email, phone, created_at`,
      [pending.fullName, pending.email, pending.phone]
    );
    req.session.studentId = result.rows[0].id;
    delete req.session.pendingRegistration;
    req.session.regenerate(error => {
      if (error) { console.error('Session regeneration failed:', error); return res.status(500).json({ error: 'Verification succeeded but sign-in failed. Please sign in again.' }); }
      req.session.studentId = result.rows[0].id;
      req.session.save(saveError => {
        if (saveError) return res.status(500).json({ error: 'Could not create a secure login session. Please try again.' });
        res.json({ ok: true, student: result.rows[0] });
      });
    });
  } catch (error) {
    console.error('OTP verification or student save failed:', error.message);
    if (error.code === '23505') return res.status(409).json({ error: 'This email is already registered with another account.' });
    res.status(502).json({ error: 'We could not verify this OTP right now. Please try again.' });
  }
});

app.post('/api/auth/logout', requireStudent, (req, res) => {
  req.session.destroy(error => {
    if (error) return res.status(500).json({ error: 'Could not log out. Please try again.' });
    res.clearCookie('quantx.sid', { httpOnly: true, secure: isProduction, sameSite: 'strict' });
    res.json({ ok: true });
  });
});

app.get('/api/student/profile', requireStudent, async (req, res) => {
  const result = await pool.query('SELECT id, full_name, email, phone, phone_verified_at, created_at, last_login_at FROM students WHERE id = $1', [req.session.studentId]);
  if (!result.rowCount) return res.status(404).json({ error: 'Student account not found.' });
  res.json({ student: result.rows[0] });
});

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', etag: true, maxAge: isProduction ? '1h' : 0 }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

async function start() {
  await pool.query(`CREATE TABLE IF NOT EXISTS students (
    id BIGSERIAL PRIMARY KEY,
    full_name VARCHAR(80) NOT NULL,
    email VARCHAR(254) NOT NULL UNIQUE,
    phone VARCHAR(16) NOT NULL UNIQUE,
    phone_verified_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  app.listen(port, () => console.log(`QuantX Academy is running on port ${port}`));
}
start().catch(error => { console.error('Could not start QuantX Academy:', error); process.exit(1); });
