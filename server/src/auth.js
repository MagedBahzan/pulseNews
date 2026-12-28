import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, OWNER_ENROLLMENT_FILE, SESSION_SECRET_FILE } from './config.js';
import { writeEnvValues, ensurePrivateMode } from './db.js';
import { validateUsername, normalizeUsername } from './passwords.js';

export const ROLES = Object.freeze({ owner: 'owner', moderator: 'moderator', writer: 'writer' });
export const MEMBER_ROLES = Object.freeze(['moderator', 'writer']);

const OWNER_TOKEN_TTL_MS = 30 * 60 * 1000;
const MEMBER_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const MAX_CHALLENGES = 5000;
const OWNER_CONTEXT = 'newspulse-owner-login:';

let cachedSecret = '';
const revoked = new Map();
const challenges = new Map();

export function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function normalizeRole(role) {
  if (role === 'owner') return 'owner';
  if (role === 'moderator' || role === 'admin') return 'moderator';
  return 'writer';
}

// ---------- signing secret ----------

function getSecret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = (config.adminSessionSecret || '').trim();
  if (fromEnv.length >= 32) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  try {
    const existing = fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) {
      ensurePrivateMode(SESSION_SECRET_FILE);
      cachedSecret = existing;
      return cachedSecret;
    }
  } catch {
    // first run: generate below
  }
  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.mkdirSync(path.dirname(SESSION_SECRET_FILE), { recursive: true });
  } catch {
    // directory already exists
  }
  try {
    fs.writeFileSync(SESSION_SECRET_FILE, generated, { mode: 0o600 });
    ensurePrivateMode(SESSION_SECRET_FILE);
  } catch (err) {
    console.warn('[auth] could not persist token secret:', err.message);
  }
  cachedSecret = generated;
  return cachedSecret;
}

function sign(payload) {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
}

function pruneRevoked() {
  const now = Date.now();
  for (const [jti, exp] of revoked) {
    if (exp <= now) revoked.delete(jti);
  }
}

export function issueToken({ sub, username, role, kid = '', sv }, ttlMs) {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      sub: String(sub),
      username,
      role,
      ...(kid ? { kid } : {}),
      ...(sv !== undefined ? { sv } : {}),
      jti: crypto.randomBytes(12).toString('base64url'),
      iat: now,
      exp: now + ttlMs,
    })
  ).toString('base64url');
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(now + ttlMs).toISOString() };
}

export function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = Buffer.from(sign(parts[0]));
  const provided = Buffer.from(parts[1]);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (
      !data ||
      typeof data.sub !== 'string' ||
      typeof data.username !== 'string' ||
      typeof data.exp !== 'number' ||
      typeof data.jti !== 'string' ||
      data.exp <= Date.now()
    ) {
      return null;
    }
    if (revoked.has(data.jti)) return null;
    return data;
  } catch {
    return null;
  }
}

export function revokeToken(token) {
  const data = verifyToken(token);
  if (!data) return;
  if (revoked.size > 10000) pruneRevoked();
  revoked.set(data.jti, data.exp);
}

// ---------- owner public key ----------

function parseOwnerKey(publicKeyBase64) {
  const raw = Buffer.from(String(publicKeyBase64 || ''), 'base64');
  if (raw.length < 32 || raw.length > 256) throw httpError('Invalid owner public key.', 400);
  let key;
  try {
    key = crypto.createPublicKey({ key: raw, format: 'der', type: 'spki' });
  } catch {
    throw httpError('Invalid owner public key.', 400);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw httpError('Owner public key must be an Ed25519 key.', 400);
  const canonical = key.export({ type: 'spki', format: 'der' }).toString('base64');
  const kid = crypto.createHash('sha256').update(canonical).digest('base64url').slice(0, 22);
  return { key, canonical, kid };
}

export function ownerFingerprint(publicKeyBase64) {
  try {
    return parseOwnerKey(publicKeyBase64).kid;
  } catch {
    return '';
  }
}

export function currentOwner() {
  if (!config.ownerPublicKey) return null;
  try {
    const parsed = parseOwnerKey(config.ownerPublicKey);
    return { ...parsed, username: config.ownerName || 'Owner' };
  } catch {
    return null;
  }
}

export function isOwnerEnrolled() {
  return Boolean(currentOwner());
}

function generateEnrollmentToken() {
  const token = crypto.randomBytes(24).toString('base64url');
  try {
    fs.mkdirSync(path.dirname(OWNER_ENROLLMENT_FILE), { recursive: true });
    fs.writeFileSync(OWNER_ENROLLMENT_FILE, token, { mode: 0o600 });
    ensurePrivateMode(OWNER_ENROLLMENT_FILE);
  } catch (err) {
    console.warn('[owner] could not persist enrollment code:', err.message);
  }
  return token;
}

function readEnrollmentToken() {
  if (config.ownerEnrollmentToken && config.ownerEnrollmentToken.length >= 16) return config.ownerEnrollmentToken;
  try {
    const existing = fs.readFileSync(OWNER_ENROLLMENT_FILE, 'utf8').trim();
    if (existing.length >= 16) {
      ensurePrivateMode(OWNER_ENROLLMENT_FILE);
      return existing;
    }
  } catch {
    // generate below
  }
  return generateEnrollmentToken();
}

export function initOwnerState() {
  if (isOwnerEnrolled()) {
    console.log(`[owner] owner enrolled as "${config.ownerName || 'Owner'}" (public key ${ownerFingerprint(config.ownerPublicKey)})`);
    return;
  }
  readEnrollmentToken();
  console.log(`[owner] no owner enrolled yet. One-time enrollment code is stored in ${OWNER_ENROLLMENT_FILE}`);
}

function tokensMatch(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided ?? '')).digest();
  const b = crypto.createHash('sha256').update(String(expected ?? '')).digest();
  return crypto.timingSafeEqual(a, b);
}

export function enrollOwner({ token, publicKey, username } = {}) {
  if (isOwnerEnrolled()) {
    throw httpError('An owner is already enrolled. Only one owner is allowed; use owner key rotation to replace the key.', 409);
  }
  const expected = readEnrollmentToken();
  if (!tokensMatch(token, expected)) throw httpError('Invalid enrollment code.', 403);
  const cleanUsername = normalizeUsername(username);
  const nameError = validateUsername(cleanUsername);
  if (nameError) throw httpError(nameError, 400);
  const parsed = parseOwnerKey(publicKey);
  writeEnvValues({ OWNER_PUBLIC_KEY: parsed.canonical, OWNER_NAME: cleanUsername });
  config.ownerPublicKey = parsed.canonical;
  config.ownerName = cleanUsername;
  try {
    fs.rmSync(OWNER_ENROLLMENT_FILE, { force: true });
  } catch {
    // already removed
  }
  console.log(`[owner] owner "${cleanUsername}" enrolled (public key ${parsed.kid})`);
  return { username: cleanUsername, kid: parsed.kid };
}

export function rotateOwnerKey({ publicKey } = {}) {
  if (!isOwnerEnrolled()) throw httpError('No owner is enrolled yet.', 409);
  const parsed = parseOwnerKey(publicKey);
  writeEnvValues({ OWNER_PUBLIC_KEY: parsed.canonical });
  config.ownerPublicKey = parsed.canonical;
  console.log(`[owner] owner public key rotated to ${parsed.kid}; previous sessions were invalidated`);
  return { kid: parsed.kid };
}

// ---------- owner challenges ----------

export function createOwnerChallenge() {
  const now = Date.now();
  for (const [key, value] of challenges) {
    if (value.expiresAt <= now) challenges.delete(key);
  }
  while (challenges.size >= MAX_CHALLENGES) {
    const oldest = challenges.keys().next().value;
    challenges.delete(oldest);
  }
  const challenge = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + CHALLENGE_TTL_MS;
  challenges.set(challenge, { expiresAt });
  return { challenge, expiresAt: new Date(expiresAt).toISOString() };
}

function ownerMessage(context, challenge) {
  return `${context}${challenge}`;
}

export function loginOwner({ challenge, signature } = {}) {
  const owner = currentOwner();
  if (!owner) throw httpError('No owner is enrolled on this server yet.', 409);
  if (typeof challenge !== 'string' || typeof signature !== 'string') {
    throw httpError('Challenge and signature are required.', 400);
  }
  const entry = challenges.get(challenge);
  if (!entry || entry.expiresAt <= Date.now()) {
    challenges.delete(challenge);
    throw httpError('Login challenge expired or unknown. Try again.', 401);
  }
  challenges.delete(challenge);
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.from(ownerMessage(OWNER_CONTEXT, challenge), 'utf8'), owner.key, Buffer.from(signature, 'base64url'));
  } catch {
    ok = false;
  }
  if (!ok) throw httpError('Owner signature is not valid.', 401);
  const { token, expiresAt } = issueToken(
    { sub: `owner:${owner.kid}`, username: owner.username, role: ROLES.owner, kid: owner.kid },
    OWNER_TOKEN_TTL_MS
  );
  return { token, expiresAt, user: { id: `owner:${owner.kid}`, username: owner.username, role: ROLES.owner } };
}

export { OWNER_TOKEN_TTL_MS, MEMBER_TOKEN_TTL_MS };
