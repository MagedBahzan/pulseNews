import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_ROOT = path.resolve(__dirname, '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');
// State directory holds .env, .admin-secret and .owner-enrollment. Overridable for isolated tests.
export const STATE_DIR = process.env.NEWSPULSE_STATE_DIR ? path.resolve(process.env.NEWSPULSE_STATE_DIR) : SERVER_ROOT;
export const ENV_PATH = path.join(STATE_DIR, '.env');

// Always read the env file so the app behaves the same regardless of the working directory.
dotenv.config({ path: ENV_PATH });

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
  // Optional fixed signing secret for session tokens; otherwise a random one is stored in server/.admin-secret.
  adminSessionSecret: (process.env.ADMIN_SESSION_SECRET || '').trim(),
  // Number of reverse proxy hops to trust (e.g. 1 behind Nginx). Never "true": that lets clients spoof X-Forwarded-For.
  trustProxy: (process.env.TRUST_PROXY || '').trim(),

  // Local MongoDB server installed on this machine (managed separately with MongoDB Compass).
  mongoUri: (process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/newswepsite').trim(),
  mongoDefaultUri: 'mongodb://127.0.0.1:27017',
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

  // Owner (single, responsible manager): only the public key lives here. The private key never leaves the owner's desktop vault.
  ownerName: (process.env.OWNER_NAME || '').trim(),
  ownerPublicKey: (process.env.OWNER_PUBLIC_KEY || '').trim(),
  ownerEnrollmentToken: (process.env.OWNER_ENROLLMENT_TOKEN || '').trim(),
};

export const OWNER_ENROLLMENT_FILE = path.join(STATE_DIR, '.owner-enrollment');
export const SESSION_SECRET_FILE = path.join(STATE_DIR, '.admin-secret');
