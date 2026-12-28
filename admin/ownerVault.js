// Local encrypted vault for the single owner (responsible manager).
// The owner account never exists in the website database or server/.env (only its public key is enrolled there).
// On disk: the vault payload is encrypted with the OS keystore (Electron safeStorage) when available,
// and the Ed25519 private key inside is always encrypted with AES-256-GCM using a scrypt-derived key from the owner password.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { SCRYPT_PARAMS, validateUsername, validatePassword, normalizeUsername } from './auth.js';

const scryptAsync = promisify(crypto.scrypt);
const VAULT_FILE = 'owner-vault.json';
const VAULT_VERSION = 1;
const INNER_PREFIX = 'inner:v1:';
const KEYSTORE_PREFIX = 'keystore:v1:';
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const MAXMEM = 128 * 1024 * 1024;
export const OWNER_LOGIN_CONTEXT = 'newspulse-owner-login:';

export function vaultPath(dir) {
  return path.join(dir, VAULT_FILE);
}

function keystoreAvailable(safeStorage) {
  try {
    return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
  } catch {
    return false;
  }
}

async function deriveKey(password, salt) {
  return scryptAsync(String(password).normalize('NFKC'), salt, KEY_LENGTH, { ...SCRYPT_PARAMS, maxmem: MAXMEM });
}

function fingerprint(publicKeyBase64) {
  return crypto.createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest('base64url').slice(0, 22);
}

function encryptPrivateKey(privateKeyDer, key) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(privateKeyDer), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decryptPrivateKey(record, key) {
  try {
    const iv = Buffer.from(record.iv, 'base64');
    const tag = Buffer.from(record.tag, 'base64');
    const data = Buffer.from(record.data, 'base64');
    if (iv.length !== IV_LENGTH || tag.length !== 16 || !data.length) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    return null;
  }
}

function writeVaultFile(dir, inner, safeStorage) {
  const json = JSON.stringify(inner);
  const payload = keystoreAvailable(safeStorage)
    ? `${KEYSTORE_PREFIX}${safeStorage.encryptString(json).toString('base64')}`
    : `${INNER_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
  const target = vaultPath(dir);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, payload, { mode: 0o600 });
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // best effort on platforms without POSIX permissions
  }
}

function readVaultInner(dir, safeStorage) {
  let raw;
  try {
    raw = fs.readFileSync(vaultPath(dir), 'utf8').trim();
  } catch {
    return null;
  }
  if (!raw) return null;
  if (raw.startsWith(KEYSTORE_PREFIX)) {
    if (!keystoreAvailable(safeStorage)) throw new Error('The owner vault is locked to this computer and cannot be read on this system.');
    const json = safeStorage.decryptString(Buffer.from(raw.slice(KEYSTORE_PREFIX.length), 'base64'));
    return JSON.parse(json);
  }
  if (raw.startsWith(INNER_PREFIX)) {
    return JSON.parse(Buffer.from(raw.slice(INNER_PREFIX.length), 'base64').toString('utf8'));
  }
  throw new Error('The owner vault file has an unsupported format.');
}

export function vaultExists(dir) {
  try {
    return fs.existsSync(vaultPath(dir));
  } catch {
    return false;
  }
}

// Reads non-secret metadata (username, public key) without needing the password.
export function readVaultMeta(dir, safeStorage) {
  if (!vaultExists(dir)) return null;
  try {
    const inner = readVaultInner(dir, safeStorage);
    if (!inner || inner.version !== VAULT_VERSION) return null;
    return { username: inner.username, publicKey: inner.publicKey, kid: inner.kid };
  } catch {
    return { unreadable: true };
  }
}

export async function createVault(dir, { username, password } = {}, safeStorage) {
  if (vaultExists(dir)) throw new Error('An owner vault already exists on this computer.');
  const cleanUsername = normalizeUsername(username);
  const nameError = validateUsername(cleanUsername);
  if (nameError) throw new Error(nameError);
  const passError = validatePassword(password, cleanUsername);
  if (passError) throw new Error(passError);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  const salt = crypto.randomBytes(SALT_LENGTH);
  const key = await deriveKey(password, salt);
  const inner = {
    version: VAULT_VERSION,
    username: cleanUsername,
    publicKey: publicKeyDer.toString('base64'),
    kid: fingerprint(publicKeyDer.toString('base64')),
    kdf: { algorithm: 'scrypt', N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p, salt: salt.toString('base64') },
    privateKey: encryptPrivateKey(privateKeyDer, key),
    createdAt: new Date().toISOString(),
  };
  writeVaultFile(dir, inner, safeStorage);
  return { username: inner.username, publicKey: inner.publicKey, kid: inner.kid };
}

export async function unlockVault(dir, password, safeStorage) {
  if (!vaultExists(dir)) throw new Error('No owner vault exists on this computer yet.');
  const inner = readVaultInner(dir, safeStorage);
  if (!inner || inner.version !== VAULT_VERSION) throw new Error('The owner vault file is not valid.');
  const salt = Buffer.from(inner.kdf?.salt || '', 'base64');
  const key = await deriveKey(typeof password === 'string' ? password : '', salt);
  const privateKeyDer = decryptPrivateKey(inner.privateKey || {}, key);
  if (!privateKeyDer) throw new Error('Incorrect owner password.');
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
  } catch {
    throw new Error('The owner vault private key is corrupted.');
  }
  return { username: inner.username, publicKey: inner.publicKey, kid: inner.kid, privateKey };
}

export async function changeVaultPassword(dir, { currentPassword, newPassword, username } = {}, safeStorage) {
  const unlocked = await unlockVault(dir, currentPassword, safeStorage);
  const passError = validatePassword(newPassword, username || unlocked.username);
  if (passError) throw new Error(passError);
  if (newPassword === currentPassword) throw new Error('New password must be different from the current one.');

  const inner = readVaultInner(dir, safeStorage);
  const privateKeyDer = unlocked.privateKey.export({ type: 'pkcs8', format: 'der' });
  const salt = crypto.randomBytes(SALT_LENGTH);
  const key = await deriveKey(newPassword, salt);
  inner.kdf = { algorithm: 'scrypt', N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p, salt: salt.toString('base64') };
  inner.privateKey = encryptPrivateKey(privateKeyDer, key);
  inner.updatedAt = new Date().toISOString();
  writeVaultFile(dir, inner, safeStorage);
  return { username: inner.username, publicKey: inner.publicKey, kid: inner.kid };
}

export function signOwnerChallenge(privateKey, challenge) {
  return crypto.sign(null, Buffer.from(`${OWNER_LOGIN_CONTEXT}${challenge}`, 'utf8'), privateKey).toString('base64url');
}

export function deleteVault(dir) {
  try {
    fs.rmSync(vaultPath(dir), { force: true });
  } catch {
    // nothing to delete
  }
}
