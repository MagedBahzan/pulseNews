import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAXMEM = 128 * 1024 * 1024;
export const SCRYPT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 });

const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
export const PASSWORD_MIN = 10;
const WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  '1234567890',
  '12345678910',
  'qwerty12345',
  'qwerty123456',
  'admin12345',
  'admin123456',
  'letmein123',
  'iloveyou12',
  'welcome123',
  'newspulse1',
  'newspulse123',
]);

export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function validateUsername(username) {
  if (!username) return 'Username is required.';
  if (!USERNAME_PATTERN.test(username)) {
    return 'Username must be 3–32 characters using letters, numbers, dots, dashes or underscores.';
  }
  return '';
}

export function validatePassword(password, username = '') {
  if (typeof password !== 'string' || !password) return 'Password is required.';
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`;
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

export async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const hash = await deriveKey(password, salt, SCRYPT_PARAMS);
  return {
    algorithm: 'scrypt',
    params: { ...SCRYPT_PARAMS },
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
  };
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof stored.salt !== 'string' || typeof stored.hash !== 'string') return false;
  const salt = Buffer.from(stored.salt, 'base64');
  const hash = Buffer.from(stored.hash, 'base64');
  if (salt.length < 8 || hash.length < 32) return false;
  const derived = await deriveKey(password, salt, normalizeParams(stored.params));
  return derived.length === hash.length && crypto.timingSafeEqual(derived, hash);
}

// Keeps unknown-username logins as slow as wrong-password logins.
export async function verifyDummy(password) {
  await deriveKey(typeof password === 'string' ? password : '', Buffer.alloc(SALT_LENGTH), SCRYPT_PARAMS);
}
