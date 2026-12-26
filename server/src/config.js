import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

// Always read server/.env so the app behaves the same regardless of the working directory.
dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const toBool = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
};

const port = toInt(process.env.PORT, 5000);
const host = process.env.HOST || '127.0.0.1';
const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',

  port,
  host,
  // Base URL the desktop admin app uses to update the running website server.
  serverUrl: (process.env.SERVER_URL || `http://${localHost}:${port}`).trim().replace(/\/+$/, ''),
  // Optional fixed signing secret for admin API tokens; otherwise a random one is stored in server/.admin-secret.
  adminSessionSecret: (process.env.ADMIN_SESSION_SECRET || '').trim(),
  trustProxy: (process.env.TRUST_PROXY || '').trim(),

  // Local MongoDB server installed on this machine (managed separately with MongoDB Compass).
  mongoUri: (process.env.MONGODB_URI || 'mongodb://127.0.0.1:27018/newswepsite').trim(),
  mongoDefaultUri: 'mongodb://127.0.0.1:27018',
  defaultDbName: 'newswepsite',
  seedOnEmpty: toBool(process.env.SEED_ON_EMPTY, true),

  clientOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  serveClient: toBool(process.env.SERVE_CLIENT, true),
  clientDist: path.resolve(PROJECT_ROOT, 'client', 'dist'),

  rateLimitMax: Math.max(10, toInt(process.env.RATE_LIMIT_MAX, 120)),

  siteUrl: (process.env.SITE_URL || 'http://localhost:5173').trim(),
};
