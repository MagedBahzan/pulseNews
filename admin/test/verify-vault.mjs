// Verifies the desktop owner vault (admin/ownerVault.js): encryption at rest, password rules,
// tamper detection, keystore wrapping, Ed25519 challenge signatures and metadata.
// Run: node admin/test/verify-vault.mjs   (or: cd admin && node test/verify-vault.mjs)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  vaultPath,
  vaultExists,
  readVaultMeta,
  createVault,
  unlockVault,
  changeVaultPassword,
  signOwnerChallenge,
  deleteVault,
  OWNER_LOGIN_CONTEXT,
} from '../ownerVault.js';
import { validateUsername, validatePassword, SCRYPT_PARAMS } from '../auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newspulse-vault-'));
let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed + failed} - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok ${passed + failed} - ${name}\n    ${err.message}`);
  }
}

async function expectError(fn, pattern) {
  let error = null;
  try {
    await fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error, `expected an error matching ${pattern}`);
  assert.match(error.message, pattern);
}

function freshDir(label) {
  const dir = path.join(tmpRoot, `${label}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const USER = 'owner_editor';
const PASS = 'StrongOwner2026';
const PASS2 = 'EvenStronger2027';

function fakeKeystore() {
  // Reversible stand-in for Electron safeStorage: wraps bytes with a fixed prefix + XOR so tampering is detectable.
  const KEY = crypto.createHash('sha256').update('test-keystore').digest();
  const xor = (buf) => {
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ KEY[i % KEY.length];
    return out;
  };
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.concat([Buffer.from('ks1:'), xor(Buffer.from(String(value), 'utf8'))]),
    decryptString: (buf) => {
      assert.ok(Buffer.isBuffer(buf) && buf.subarray(0, 4).toString() === 'ks1:', 'keystore blob is not ours');
      return xor(buf.subarray(4)).toString('utf8');
    },
  };
}

function readInnerPlain(dir) {
  const raw = fs.readFileSync(vaultPath(dir), 'utf8').trim();
  assert.ok(raw.startsWith('inner:v1:'), 'expected fallback inner:v1 format');
  return JSON.parse(Buffer.from(raw.slice('inner:v1:'.length), 'base64').toString('utf8'));
}

try {
  // ---------- password and username policy ----------
  await check('username rules reject invalid and accept valid names', () => {
    assert.notEqual(validateUsername(''), '');
    assert.notEqual(validateUsername('ab'), '');
    assert.notEqual(validateUsername('bad name'), '');
    assert.equal(validateUsername('owner_editor'), '');
  });

  await check('password rules enforce length, letter, digit, username and common-list checks', () => {
    assert.match(validatePassword('short1'), /at least 10/);
    assert.match(validatePassword('abcdefghij'), /letter and one number/);
    assert.match(validatePassword('1234567890'), /letter and one number/);
    assert.match(validatePassword('abcdefghijkl'), /letter and one number/);
    assert.match(validatePassword('owner20261', 'owner20261'), /same as the username/);
    assert.match(validatePassword('Password123', 'owner_editor'), /too common/);
    assert.equal(validatePassword(PASS, USER), '');
  });

  // ---------- fallback vault (no OS keystore) ----------
  const dir1 = freshDir('plain');

  await check('createVault rejects weak password and invalid username', async () => {
    await expectError(() => createVault(dir1, { username: 'x', password: PASS }), /3–32 characters/);
    await expectError(() => createVault(dir1, { username: USER, password: 'weak' }), /at least 10/);
    assert.equal(vaultExists(dir1), false);
  });

  let meta1;
  await check('createVault writes an inner:v1 vault with no plaintext secrets', async () => {
    meta1 = await createVault(dir1, { username: USER, password: PASS });
    assert.equal(meta1.username, USER);
    assert.equal(meta1.kid.length, 22);
    const expectedKid = crypto.createHash('sha256').update(Buffer.from(meta1.publicKey, 'base64')).digest('base64url').slice(0, 22);
    assert.equal(meta1.kid, expectedKid);
    const raw = fs.readFileSync(vaultPath(dir1), 'utf8');
    assert.ok(raw.startsWith('inner:v1:'));
    assert.ok(!raw.includes(PASS), 'password must not be stored in the vault');
    assert.ok(!raw.includes(USER), 'username must not appear as plaintext');
    const inner = readInnerPlain(dir1);
    assert.equal(inner.version, 1);
    assert.equal(inner.kdf.algorithm, 'scrypt');
    assert.equal(inner.kdf.N, SCRYPT_PARAMS.N);
    assert.equal(inner.kdf.r, SCRYPT_PARAMS.r);
    assert.equal(inner.kdf.p, SCRYPT_PARAMS.p);
    assert.ok(Buffer.from(inner.kdf.salt, 'base64').length >= 16);
    assert.equal(Buffer.from(inner.privateKey.iv, 'base64').length, 12);
    assert.equal(Buffer.from(inner.privateKey.tag, 'base64').length, 16);
    assert.ok(inner.privateKey.data.length > 0);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(vaultPath(dir1)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  });

  await check('createVault refuses to overwrite an existing vault', async () => {
    await expectError(() => createVault(dir1, { username: USER, password: PASS }), /already exists/);
  });

  await check('readVaultMeta works without the password', () => {
    const meta = readVaultMeta(dir1);
    assert.deepEqual(meta, { username: USER, publicKey: meta1.publicKey, kid: meta1.kid });
  });

  await check('unlockVault rejects a wrong password', async () => {
    await expectError(() => unlockVault(dir1, 'WrongPassword2026'), /Incorrect owner password/);
  });

  let unlocked1;
  await check('unlockVault returns the Ed25519 key matching the enrolled public key', async () => {
    unlocked1 = await unlockVault(dir1, PASS);
    assert.equal(unlocked1.username, USER);
    assert.equal(unlocked1.publicKey, meta1.publicKey);
    assert.equal(unlocked1.kid, meta1.kid);
    const derivedPublic = crypto.createPublicKey(unlocked1.privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal(derivedPublic, meta1.publicKey);
    const privDerB64 = unlocked1.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
    const raw = fs.readFileSync(vaultPath(dir1), 'utf8');
    assert.ok(!raw.includes(privDerB64), 'private key must never be stored in plaintext');
    assert.ok(!raw.includes(privDerB64.slice(0, 24)), 'private key fragments must not appear');
    const inner = readInnerPlain(dir1);
    assert.notEqual(inner.privateKey.data, privDerB64);
  });

  await check('signOwnerChallenge produces a verifiable domain-separated signature', async () => {
    const challenge = crypto.randomBytes(32).toString('base64url');
    const signature = signOwnerChallenge(unlocked1.privateKey, challenge);
    const publicKey = crypto.createPublicKey({ key: Buffer.from(meta1.publicKey, 'base64'), format: 'der', type: 'spki' });
    const message = Buffer.from(`${OWNER_LOGIN_CONTEXT}${challenge}`, 'utf8');
    assert.equal(crypto.verify(null, message, publicKey, Buffer.from(signature, 'base64url')), true);
    assert.equal(crypto.verify(null, Buffer.from(challenge, 'utf8'), publicKey, Buffer.from(signature, 'base64url')), false);
    assert.equal(crypto.verify(null, Buffer.from(`${OWNER_LOGIN_CONTEXT}${challenge}x`, 'utf8'), publicKey, Buffer.from(signature, 'base64url')), false);
    assert.equal(OWNER_LOGIN_CONTEXT, 'newspulse-owner-login:');
  });

  await check('tampering with the encrypted private key is detected', async () => {
    const dir = freshDir('tamper');
    const meta = await createVault(dir, { username: USER, password: PASS });
    const inner = readInnerPlain(dir);
    const bytes = Buffer.from(inner.privateKey.data, 'base64');
    bytes[0] ^= 0xff;
    inner.privateKey.data = bytes.toString('base64');
    fs.writeFileSync(vaultPath(dir), `inner:v1:${Buffer.from(JSON.stringify(inner)).toString('base64')}`);
    await expectError(() => unlockVault(dir, PASS), /Incorrect owner password/);
    assert.deepEqual(readVaultMeta(dir), { username: USER, publicKey: meta.publicKey, kid: meta.kid });
  });

  await check('tampering with the auth tag or salt is detected', async () => {
    const dir = freshDir('tamper2');
    await createVault(dir, { username: USER, password: PASS });
    const inner = readInnerPlain(dir);
    const tag = Buffer.from(inner.privateKey.tag, 'base64');
    tag[0] ^= 0xff;
    inner.privateKey.tag = tag.toString('base64');
    fs.writeFileSync(vaultPath(dir), `inner:v1:${Buffer.from(JSON.stringify(inner)).toString('base64')}`);
    await expectError(() => unlockVault(dir, PASS), /Incorrect owner password/);
    const inner2 = readInnerPlain(dir);
    inner2.kdf.salt = Buffer.alloc(16).toString('base64');
    fs.writeFileSync(vaultPath(dir), `inner:v1:${Buffer.from(JSON.stringify(inner2)).toString('base64')}`);
    await expectError(() => unlockVault(dir, PASS), /Incorrect owner password/);
  });

  await check('corrupted or unsupported vault files are rejected', async () => {
    const dir = freshDir('corrupt');
    fs.writeFileSync(vaultPath(dir), 'not-a-vault');
    await expectError(() => unlockVault(dir, PASS), /unsupported format/);
    assert.deepEqual(readVaultMeta(dir), { unreadable: true });
    fs.writeFileSync(vaultPath(dir), 'inner:v1:!!!notbase64!!!');
    await expectError(() => unlockVault(dir, PASS), /./);
    assert.deepEqual(readVaultMeta(dir), { unreadable: true });
  });

  await check('changeVaultPassword rotates salt and ciphertext but keeps the same key', async () => {
    const dir = freshDir('change');
    const meta = await createVault(dir, { username: USER, password: PASS });
    const before = readInnerPlain(dir);
    await expectError(() => changeVaultPassword(dir, { currentPassword: 'WrongPassword2026', newPassword: PASS2, username: USER }), /Incorrect owner password/);
    await expectError(() => changeVaultPassword(dir, { currentPassword: PASS, newPassword: PASS, username: USER }), /different from the current/);
    await expectError(() => changeVaultPassword(dir, { currentPassword: PASS, newPassword: 'weakpass', username: USER }), /at least 10/);
    assert.equal((await unlockVault(dir, PASS)).publicKey, meta.publicKey, 'failed changes must not alter the vault');
    const res = await changeVaultPassword(dir, { currentPassword: PASS, newPassword: PASS2, username: USER });
    assert.equal(res.publicKey, meta.publicKey);
    assert.equal(res.kid, meta.kid);
    const after = readInnerPlain(dir);
    assert.notEqual(after.kdf.salt, before.kdf.salt);
    assert.notEqual(after.privateKey.data, before.privateKey.data);
    assert.notEqual(after.privateKey.iv, before.privateKey.iv);
    await expectError(() => unlockVault(dir, PASS), /Incorrect owner password/);
    const unlocked = await unlockVault(dir, PASS2);
    assert.equal(unlocked.publicKey, meta.publicKey);
    assert.equal(crypto.createPublicKey(unlocked.privateKey).export({ type: 'spki', format: 'der' }).toString('base64'), meta.publicKey);
  });

  await check('separate vaults use independent keys and salts', async () => {
    const a = freshDir('a');
    const b = freshDir('b');
    const ma = await createVault(a, { username: USER, password: PASS });
    const mb = await createVault(b, { username: USER, password: PASS });
    assert.notEqual(ma.publicKey, mb.publicKey);
    assert.notEqual(readInnerPlain(a).kdf.salt, readInnerPlain(b).kdf.salt);
  });

  // ---------- keystore-wrapped vault ----------
  const dir2 = freshDir('keystore');
  const keystore = fakeKeystore();

  await check('keystore vault wraps the payload with keystore:v1 and unlocks only with the keystore', async () => {
    const meta = await createVault(dir2, { username: USER, password: PASS }, keystore);
    const raw = fs.readFileSync(vaultPath(dir2), 'utf8');
    assert.ok(raw.startsWith('keystore:v1:'));
    assert.ok(!raw.includes(PASS));
    assert.deepEqual(readVaultMeta(dir2, keystore), { username: USER, publicKey: meta.publicKey, kid: meta.kid });
    assert.deepEqual(readVaultMeta(dir2), { unreadable: true });
    await expectError(() => unlockVault(dir2, PASS), /locked to this computer/);
    await expectError(() => unlockVault(dir2, 'WrongPassword2026', keystore), /Incorrect owner password/);
    const unlocked = await unlockVault(dir2, PASS, keystore);
    const derived = crypto.createPublicKey(unlocked.privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal(derived, meta.publicKey);
    const changed = await changeVaultPassword(dir2, { currentPassword: PASS, newPassword: PASS2, username: USER }, keystore);
    assert.equal(changed.publicKey, meta.publicKey);
    assert.ok(fs.readFileSync(vaultPath(dir2), 'utf8').startsWith('keystore:v1:'));
    await expectError(() => unlockVault(dir2, PASS, keystore), /Incorrect owner password/);
    assert.equal((await unlockVault(dir2, PASS2, keystore)).publicKey, meta.publicKey);
  });

  await check('a keystore that reports unavailable falls back to inner:v1', async () => {
    const dir = freshDir('nokeystore');
    const unavailable = { ...fakeKeystore(), isEncryptionAvailable: () => false };
    await createVault(dir, { username: USER, password: PASS }, unavailable);
    assert.ok(fs.readFileSync(vaultPath(dir), 'utf8').startsWith('inner:v1:'));
    assert.equal((await unlockVault(dir, PASS, unavailable)).username, USER);
  });

  await check('deleteVault removes the vault file', () => {
    deleteVault(dir1);
    assert.equal(vaultExists(dir1), false);
    assert.equal(readVaultMeta(dir1), null);
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\n${passed}/${passed + failed} vault checks passed`);
if (failed) process.exit(1);
