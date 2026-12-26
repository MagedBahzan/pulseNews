import express from 'express';
import mongoose from 'mongoose';
import { config } from '../config.js';
import { authenticateAdmin, issueAdminToken, getAdminForToken } from '../adminAuth.js';
import { switchDatabase, writeMongoUriToEnv, redactUri } from '../db.js';

const router = express.Router();

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginBuckets = new Map();

function loginRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  let bucket = loginBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > LOGIN_MAX_ATTEMPTS) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
    return res.status(429).json({ message: 'Too many attempts. Please try again later.' });
  }
  return next();
}

function parseMongoUri(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Connection URI is required.');
  if (/\s/.test(raw)) throw new Error('Connection URI must not contain spaces.');
  const match = raw.match(/^(mongodb(?:\+srv)?):\/\/([^/?#]+)(?:\/([^?#]*))?(\?[^#]*)?$/i);
  if (!match) throw new Error('Connection URI must look like mongodb://host:port or mongodb+srv://host/database');
  const [, scheme, authority, dbPath = '', query = ''] = match;
  const hostPart = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  if (!hostPart) throw new Error('Connection URI must include a host.');
  if (!/^[A-Za-z0-9.\-:[\],_]+$/.test(hostPart)) throw new Error('Connection URI contains an invalid host.');
  return {
    serverUri: `${scheme}://${authority}${query}`,
    pathDb: decodeURIComponent(dbPath.split('/')[0] || ''),
  };
}

function validateDbName(name) {
  const value = String(name ?? '').trim();
  if (!value) throw new Error('Database name is required.');
  if (value.length > 60) throw new Error('Database name must be 60 characters or fewer.');
  if (/[\/\\. "$*<>:|?\x00]/.test(value) || value.startsWith('system.')) {
    throw new Error('Database name contains characters that are not allowed (/ \\ . " $ * < > : | ? spaces).');
  }
  return value;
}

function normalizeTarget(body) {
  const rawUri = String(body?.uri ?? '').trim();
  const parsed = parseMongoUri(rawUri);
  const dbName = validateDbName(String(body?.database ?? '').trim() || parsed.pathDb);
  return { serverUri: parsed.serverUri, database: dbName };
}

function fullUriFor(target) {
  const [base, query] = target.serverUri.split('?');
  return `${base}/${target.database}${query ? `?${query}` : ''}`;
}

// Admin endpoints are only meant for the desktop app (Node HTTP client, no browser Origin).
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin || req.headers.referer) {
    return res.status(403).json({ message: 'Browser requests are not allowed.' });
  }
  return next();
});

async function requireAdmin(req, res, next) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ message: 'Administrator authentication required.' });
  try {
    const admin = await getAdminForToken(match[1]);
    if (!admin) return res.status(401).json({ message: 'Administrator authentication required.' });
    req.admin = admin;
    return next();
  } catch (err) {
    return res.status(err.status || 503).json({ message: err.message || 'Database is not connected.' });
  }
}

router.post('/session', loginRateLimit, async (req, res) => {
  try {
    const admin = await authenticateAdmin(req.body || {});
    const { token, expiresAt } = issueAdminToken(admin);
    return res.json({ token, expiresAt, admin: { username: admin.username, role: 'admin' } });
  } catch (err) {
    return res.status(err.status || 401).json({ message: err.message || 'Invalid username or password.' });
  }
});

router.get('/status', requireAdmin, (req, res) => {
  res.json({
    status: 'ok',
    admin: { username: req.admin.username, role: 'admin' },
    database: mongoose.connection.name,
    uri: redactUri(config.mongoUri),
    connected: mongoose.connection.readyState === 1,
  });
});

router.put('/database', requireAdmin, async (req, res) => {
  try {
    const target = normalizeTarget(req.body || {});
    const fullUri = fullUriFor(target);
    const result = await switchDatabase(fullUri);
    let envUpdated = false;
    let warning = '';
    try {
      writeMongoUriToEnv(fullUri);
      envUpdated = true;
    } catch (err) {
      warning = `Database switched, but server/.env could not be updated: ${err.message}`;
      console.warn('[admin-api]', warning);
    }
    return res.json({
      ok: true,
      status: 'ok',
      database: result.database || target.database,
      uri: redactUri(fullUri),
      articles: result.articles,
      envUpdated,
      warning,
      admin: { username: req.admin.username, role: 'admin' },
    });
  } catch (err) {
    return res.status(err.status || 400).json({ message: err.message || 'Could not switch database.' });
  }
});

export default router;
