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

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',

  port: toInt(process.env.PORT, 5000),
  host: process.env.HOST || '127.0.0.1',
  trustProxy: (process.env.TRUST_PROXY || '').trim(),

  mongoUri: (process.env.MONGODB_URI || '').trim(),
  mongoAutostart: toBool(process.env.MONGODB_AUTOSTART, true),
  mongoPort: toInt(process.env.MONGO_PORT, 27018),
  localDbName: (process.env.MONGO_DB || 'newswepsite').trim(),
  memoryMongoVersion: (process.env.MONGOMS_VERSION || '7.0.14').trim(),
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
