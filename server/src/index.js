import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import { config } from './config.js';
import { connectDB } from './db.js';
import { seedIfEmpty } from './seed.js';
import articlesRouter from './routes/articles.js';
import adminRouter from './routes/admin.js';

const RATE_WINDOW_MS = 60_000;
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

const app = express();
app.disable('x-powered-by');

if (config.trustProxy) {
  const hopCount = /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy === 'true' ? true : config.trustProxy;
  app.set('trust proxy', hopCount);
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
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

app.use(express.json({ limit: '16kb' }));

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
  return next();
}

// ---------- API routes ----------

app.get('/api/health', apiHeaders, (req, res) => {
  res.json({
    status: 'ok',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

app.use('/api/admin', apiHeaders, rateLimit, adminRouter);
app.use('/api', apiHeaders, rateLimit, articlesRouter);

app.use('/api', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

// ---------- Built React client (single-process deployment) ----------

const clientIndex = path.join(config.clientDist, 'index.html');
const serveClient = config.serveClient && fs.existsSync(clientIndex);

if (serveClient) {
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
  console.error('[error]', err.message || err);
  return res.status(500).json({ message: 'Internal server error' });
});

async function start() {
  await connectDB();
  if (config.seedOnEmpty) await seedIfEmpty();
  app.listen(config.port, config.host, () => {
    console.log(`[server] listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
    if (serveClient) console.log(`[server] serving website from ${config.clientDist}`);
  });
}

start().catch((err) => {
  console.error('[server] failed to start:', err.message || err);
  process.exit(1);
});
