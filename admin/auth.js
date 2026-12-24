import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60_000;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
const WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'qwerty1234',
  'admin123',
  'admin1234',
  'letmein1',
  'iloveyou1',
  'welcome1',
]);

function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validateUsername(username) {
  if (!username) return 'Username is required.';
  if (!USERNAME_PATTERN.test(username)) {
    return 'Username must be 3–32 characters using letters, numbers, dots, dashes or underscores.';
  }
  return '';
}

export function validatePassword(password, username = '') {
  if (typeof password !== 'string' || !password) return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }
  if (username && password.toLowerCase() === username.toLowerCase()) {
    return 'Password must not be the same as the username.';
  }
  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'That password is too common. Choose something less predictable.';
  }
  return '';
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function deriveKey(password, salt, params) {
  return scryptAsync(String(password).normalize('NFKC'), salt, KEY_LENGTH, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
}

function normalizeParams(raw) {
  const params = {
    N: Number(raw?.N),
    r: Number(raw?.r),
    p: Number(raw?.p),
  };
  const valid =
    Number.isInteger(params.N) && params.N >= 1024 && params.N <= 131072 && (params.N & (params.N - 1)) === 0 &&
    Number.isInteger(params.r) && params.r >= 1 && params.r <= 32 &&
    Number.isInteger(params.p) && params.p >= 1 && params.p <= 16;
  return valid ? params : { ...SCRYPT_PARAMS };
}

export function createAuth({ filePath }) {
  let account = null;
  let failedAttempts = 0;
  let lockedUntil = 0;

  function readAccount() {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!raw || raw.version !== 1 || typeof raw.username !== 'string') return null;
      if (typeof raw.salt !== 'string' || typeof raw.hash !== 'string') return null;
      const salt = Buffer.from(raw.salt, 'base64');
      const hash = Buffer.from(raw.hash, 'base64');
      if (salt.length < 8 || hash.length < 32) return null;
      return {
        username: raw.username,
        salt,
        hash,
        params: normalizeParams(raw.params),
        createdAt: raw.createdAt || null,
      };
    } catch {
      return null;
    }
  }

  function persist(username, salt, hash) {
    const now = new Date().toISOString();
    const data = {
      version: 1,
      username,
      algorithm: 'scrypt',
      params: { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p },
      salt: salt.toString('base64'),
      hash: hash.toString('base64'),
      createdAt: account?.createdAt || now,
      updatedAt: now,
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
    account = { username, salt, hash, params: { ...SCRYPT_PARAMS }, createdAt: data.createdAt };
  }

  account = readAccount();

  function lockRemainingMs() {
    return Math.max(0, lockedUntil - Date.now());
  }

  function status() {
    const remainingMs = lockRemainingMs();
    if (!remainingMs && lockedUntil) {
      lockedUntil = 0;
      failedAttempts = 0;
    }
    return {
      needsSetup: !account,
      username: account ? account.username : null,
      locked: remainingMs > 0,
      lockedRemaining: Math.ceil(remainingMs / 1000),
    };
  }

  async function setup({ username, password } = {}) {
    if (account) throw new Error('An account already exists. Sign in with your existing credentials.');
    const cleanUsername = normalizeUsername(username);
    const usernameError = validateUsername(cleanUsername);
    if (usernameError) throw new Error(usernameError);
    const passwordError = validatePassword(password, cleanUsername);
    if (passwordError) throw new Error(passwordError);

    const salt = crypto.randomBytes(SALT_LENGTH);
    const hash = await deriveKey(password, salt, SCRYPT_PARAMS);
    persist(cleanUsername, salt, hash);
    failedAttempts = 0;
    lockedUntil = 0;
    return { username: account.username };
  }

  async function login({ username, password } = {}) {
    const remainingMs = lockRemainingMs();
    if (remainingMs > 0) {
      throw new Error(`Too many failed attempts. Try again in ${Math.ceil(remainingMs / 1000)}s.`);
    }
    if (lockedUntil) {
      lockedUntil = 0;
      failedAttempts = 0;
    }

    const cleanUsername = normalizeUsername(username);
    const pass = typeof password === 'string' ? password : '';
    if (!cleanUsername || !pass) throw new Error('Enter your username and password.');

    // Always run one scrypt derivation so unknown usernames cost the same time as wrong passwords.
    const salt = account ? account.salt : Buffer.alloc(SALT_LENGTH);
    const params = account ? account.params : SCRYPT_PARAMS;
    const derived = await deriveKey(pass, salt, params);

    const hashOk = Boolean(account) && derived.length === account.hash.length && crypto.timingSafeEqual(derived, account.hash);
    const userOk = Boolean(account) && safeEqual(cleanUsername.toLowerCase(), account.username.toLowerCase());

    if (!account || !hashOk || !userOk) {
      failedAttempts += 1;
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        failedAttempts = 0;
        lockedUntil = Date.now() + LOCKOUT_MS;
        throw new Error(`Too many failed attempts. Try again in ${Math.ceil(LOCKOUT_MS / 1000)}s.`);
      }
      const left = MAX_FAILED_ATTEMPTS - failedAttempts;
      throw new Error(`Invalid username or password. ${left} attempt${left === 1 ? '' : 's'} left before a temporary lock.`);
    }

    failedAttempts = 0;
    lockedUntil = 0;
    return { username: account.username };
  }

  async function verifyCurrentPassword(password) {
    if (!account) throw new Error('No account exists.');
    const pass = typeof password === 'string' ? password : '';
    const derived = await deriveKey(pass, account.salt, account.params);
    return derived.length === account.hash.length && crypto.timingSafeEqual(derived, account.hash);
  }

  async function changePassword({ currentPassword, newPassword } = {}) {
    if (!account) throw new Error('No account exists.');
    const ok = await verifyCurrentPassword(currentPassword);
    if (!ok) throw new Error('Current password is incorrect.');
    const passwordError = validatePassword(newPassword, account.username);
    if (passwordError) throw new Error(passwordError);
    if (newPassword === currentPassword) throw new Error('New password must be different from the current one.');

    const salt = crypto.randomBytes(SALT_LENGTH);
    const hash = await deriveKey(newPassword, salt, SCRYPT_PARAMS);
    persist(account.username, salt, hash);
    failedAttempts = 0;
    lockedUntil = 0;
    return { username: account.username };
  }

  return { status, setup, login, changePassword };
}
