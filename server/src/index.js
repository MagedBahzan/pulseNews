import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import { config, ENV_PATH } from './config.js';
import { connectDB, ensurePrivateMode } from './db.js';
import { seedIfEmpty } from './seed.js';
import { initOwnerState } from './auth.js';
import { ensureUserIndexes, migrateLegacyRoles } from './users.js';
import { migrateLegacyArticleStatus } from './articleService.js';
import articlesRouter from './routes/articles.js';
import ownerRouter from './routes/owner.js';
import authRouter from './routes/auth.js';
import studioRouter from './routes/studio.js';

const RATE_WINDOW_MS = 60_000;
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

const app = express();
app.disable('x-powered-by');

// Only a concrete hop count is accepted: "true" would trust any client-supplied X-Forwarded-For value.
if (/^[1-5]$/.test(config.trustProxy)) {
  app.set('trust proxy', Number(config.trustProxy));
} else if (config.trustProxy) {
  console.warn('[server] ignoring unsafe TRUST_PROXY value; use a hop count such as 1 behind one reverse proxy');
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.isProduction && req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});

const allowedOrigins = new Set(config.clientOrigins);
app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.has(origin));
    },
    methods: ['GET', 'HEAD', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  })
);

// Large enough for long articles, still bounded.
app.use(express.json({ limit: '256kb' }));

// ---------- API rate limiting (in-memory fixed window per client IP) ----------

const rateBuckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
}, RATE_WINDOW_MS).unref();

function rateLimit(req, res, next) {
  if (req.method === 'OPTIONS') return next();
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  res.setHeader('X-RateLimit-Limit', String(config.rateLimitMax));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, config.rateLimitMax - bucket.count)));
  if (bucket.count > config.rateLimitMax) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
    return res.status(429).json({ message: 'Too many requests. Please slow down.' });
  }
  return next();
}

function apiHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', API_CSP);
  res.setHeader('Cache-Control', 'no-store');
  return next();
}

// ---------- API routes ----------

app.get('/api/health', apiHeaders, (req, res) => {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

app.use('/api/owner', apiHeaders, rateLimit, ownerRouter);
app.use('/api/auth', apiHeaders, rateLimit, authRouter);
app.use('/api/studio', apiHeaders, rateLimit, studioRouter);
app.use('/api', apiHeaders, rateLimit, articlesRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

// ---------- Built React client (single-process deployment) ----------

const clientIndex = path.join(config.clientDist, 'index.html');
const serveClient = config.serveClient && fs.existsSync(clientIndex);

if (serveClient) {
  // Never expose dotfiles (server/.env, .admin-secret, ...) or private project folders through the SPA fallback.
  app.use((req, res, next) => {
    let pathname = req.path;
    for (let depth = 0; depth < 3; depth += 1) {
      let decoded;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        return res.status(400).json({ message: 'Invalid path' });
      }
      if (decoded === pathname) break;
      pathname = decoded;
    }
    const segments = pathname.split('/').filter(Boolean);
    const isHidden = segments.some((segment) => segment.startsWith('.'));
    const isInternal = ['server', 'admin', 'docs', 'deploy', 'node_modules'].includes(segments[0]);
    if (isHidden || isInternal) {
      return res.status(404).json({ message: 'Route not found' });
    }
    return next();
  });
  app.use(
    express.static(config.clientDist, {
      index: false,
      setHeaders(res, filePath) {
        const isHashedAsset = filePath.startsWith(path.join(config.clientDist, 'assets') + path.sep);
        res.setHeader('Cache-Control', isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    })
  );
  // SPA fallback: every non-API GET returns index.html so client-side routes work on refresh.
  app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(clientIndex);
  });
}

app.use((req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request body is too large' });
  }
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ message: 'Malformed JSON body' });
  }
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error('[error]', err.message || err);
  return res.status(status).json({
    message: status >= 500 ? 'Internal server error' : err.message || 'Request failed',
  });
});

async function start() {
  if (fs.existsSync(ENV_PATH)) ensurePrivateMode(ENV_PATH);
  try {
    await connectDB();
  } catch (err) {
    // The owner lives in the desktop vault and the server keeps its public key, so owner sign-in and
    // database settings must stay available even when the website database cannot be reached.
    console.warn(`[server] ${err.message}`);
    console.warn('[server] starting with the database offline; the owner can sign in and connect a working MongoDB database.');
  }
  initOwnerState();
  if (mongoose.connection.readyState === 1) {
    await migrateLegacyRoles().catch((err) => console.warn('[db] role migration skipped:', err.message));
    await migrateLegacyArticleStatus().catch((err) => console.warn('[db] article status migration skipped:', err.message));
    await ensureUserIndexes().catch((err) => console.warn('[db] user indexes skipped:', err.message));
    if (config.seedOnEmpty) await seedIfEmpty().catch((err) => console.warn('[db] seed skipped:', err.message));
  }
  app.listen(config.port, config.host, () => {
    const dbState = mongoose.connection.readyState === 1 ? '' : ' (database offline)';
    console.log(`[server] listening on http://${config.host}:${config.port} (${config.nodeEnv})${dbState}`);
    if (serveClient) console.log(`[server] serving website from ${config.clientDist}`);
  });
}

start().catch((err) => {
  console.error('[server] failed to start:', err.message || err);
  process.exit(1);
});
