import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { SERVER_ROOT, config } from './config.js';

const scryptAsync = promisify(crypto.scrypt);
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAXMEM = 128 * 1024 * 1024;
const SCRYPT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 });

const USERS_COLLECTION = 'users';
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60_000;
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const SECRET_FILE = path.join(SERVER_ROOT, '.admin-secret');

let cachedSecret = '';

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

function getSecret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = (config.adminSessionSecret || '').trim();
  if (fromEnv.length >= 32) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  try {
    const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) {
      cachedSecret = existing;
      return cachedSecret;
    }
  } catch {
    // first run: generate below
  }
  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
  } catch (err) {
    console.warn('[admin-auth] could not persist token secret:', err.message);
  }
  cachedSecret = generated;
  return cachedSecret;
}

function sign(payload) {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
}

export function issueAdminToken(admin) {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      sub: String(admin.id),
      username: admin.username,
      role: 'admin',
      iat: now,
      exp: now + TOKEN_TTL_MS,
    })
  ).toString('base64url');
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(now + TOKEN_TTL_MS).toISOString() };
}

export function verifyAdminToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = Buffer.from(sign(parts[0]));
  const provided = Buffer.from(parts[1]);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!data || data.role !== 'admin' || typeof data.sub !== 'string' || typeof data.exp !== 'number' || data.exp <= Date.now()) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function usersCollection() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw httpError('Database is not connected.', 503);
  }
  return mongoose.connection.db.collection(USERS_COLLECTION);
}

function normalizeParams(raw) {
  const params = { N: Number(raw?.N), r: Number(raw?.r), p: Number(raw?.p) };
  const valid =
    Number.isInteger(params.N) && params.N >= 1024 && params.N <= 131072 && (params.N & (params.N - 1)) === 0 &&
    Number.isInteger(params.r) && params.r >= 1 && params.r <= 32 &&
    Number.isInteger(params.p) && params.p >= 1 && params.p <= 16;
  return valid ? params : { ...SCRYPT_PARAMS };
}

async function deriveKey(password, salt, params) {
  return scryptAsync(String(password).normalize('NFKC'), salt, KEY_LENGTH, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: MAXMEM,
  });
}

async function verifyPassword(password, stored) {
  if (!stored || typeof stored.salt !== 'string' || typeof stored.hash !== 'string') return false;
  const salt = Buffer.from(stored.salt, 'base64');
  const hash = Buffer.from(stored.hash, 'base64');
  if (salt.length < 8 || hash.length < 32) return false;
  const derived = await deriveKey(password, salt, normalizeParams(stored.params));
  return derived.length === hash.length && crypto.timingSafeEqual(derived, hash);
}

async function verifyDummy(password) {
  await deriveKey(typeof password === 'string' ? password : '', Buffer.alloc(SALT_LENGTH), SCRYPT_PARAMS);
}

// Verifies an administrator against the currently connected database (same scrypt hashes and lockout as the desktop app).
export async function authenticateAdmin({ username, password } = {}) {
  const cleanUsername = typeof username === 'string' ? username.trim() : '';
  const pass = typeof password === 'string' ? password : '';
  if (!cleanUsername || !pass) throw httpError('Enter your username and password.', 400);
  const col = usersCollection();
  const doc = await col.findOne({ usernameLower: cleanUsername.toLowerCase() });
  if (!doc) {
    await verifyDummy(pass);
    throw httpError('Invalid username or password.', 401);
  }
  const now = Date.now();
  const lockedUntil = doc.lockedUntil ? new Date(doc.lockedUntil).getTime() : 0;
  if (lockedUntil > now) {
    throw httpError(`Too many failed attempts. Try again in ${Math.ceil((lockedUntil - now) / 1000)}s.`, 429);
  }
  const ok = await verifyPassword(pass, doc.password);
  if (!ok) {
    const attempts = (lockedUntil ? 0 : doc.failedAttempts || 0) + 1;
    if (attempts >= MAX_FAILED_ATTEMPTS) {
      await col.updateOne({ _id: doc._id }, { $set: { failedAttempts: 0, lockedUntil: new Date(now + LOCKOUT_MS) } });
      throw httpError(`Too many failed attempts. Try again in ${Math.ceil(LOCKOUT_MS / 1000)}s.`, 429);
    }
    await col.updateOne({ _id: doc._id }, { $set: { failedAttempts: attempts, lockedUntil: null } });
    throw httpError('Invalid username or password.', 401);
  }
  if (doc.active === false) throw httpError('This account is disabled. Contact an administrator.', 403);
  if (doc.role !== 'admin') throw httpError('Administrator access required.', 403);
  await col.updateOne({ _id: doc._id }, { $set: { failedAttempts: 0, lockedUntil: null } });
  return { id: String(doc._id), username: doc.username, role: 'admin' };
}

// Validates the bearer token and re-checks that the administrator is still active and still an admin.
export async function getAdminForToken(token) {
  const payload = verifyAdminToken(token);
  if (!payload) return null;
  let id;
  try {
    id = new mongoose.Types.ObjectId(payload.sub);
  } catch {
    return null;
  }
  const doc = await usersCollection().findOne({ _id: id }, { projection: { username: 1, role: 1, active: 1 } });
  if (!doc || doc.role !== 'admin' || doc.active === false) return null;
  return { id: String(doc._id), username: doc.username, role: 'admin' };
}
