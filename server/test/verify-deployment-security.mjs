// Verifies that sensitive files stay private when the project is deployed to a server:
// git ignore/tracking/history, HTTP exposure of dotfiles and source folders, response hardening,
// credential redaction, and first-run state files. Runs against an isolated server and temp state.
// Run from server/: node test/verify-deployment-security.mjs
// Override MongoDB host with NEWSPULSE_TEST_MONGO_BASE (default mongodb://127.0.0.1:27018).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { createVault, unlockVault, signOwnerChallenge } from '../../admin/ownerVault.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(__dirname, '..', 'src', 'index.js');
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const MONGO_BASE = (process.env.NEWSPULSE_TEST_MONGO_BASE || 'mongodb://127.0.0.1:27018').replace(/\/+$/, '');
const SUFFIX = crypto.randomBytes(4).toString('hex');
const OWNER_USER = 'owner1';
const OWNER_PASS = 'OwnerStrong!234';
const ENV_CANARY = `ENV_CANARY_${crypto.randomBytes(8).toString('hex')}`;
const BAD_DB_USER = 'redactuser';
const BAD_DB_PASS = `RedactPass${crypto.randomBytes(6).toString('hex')}`;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'np-deploy-sec-'));
const stateDir = path.join(tmpRoot, 'state');
const vaultDir = path.join(tmpRoot, 'vault');
const envPath = path.join(stateDir, '.env');
const adminSecretPath = path.join(stateDir, '.admin-secret');
const enrollmentPath = path.join(stateDir, '.owner-enrollment');
const results = [];
const skipped = [];
let child;
let serverLog = '';
let ownerToken = '';
let ownerPublicKey = '';
let adminSecret = '';
let enrollmentCode = '';

function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : `  -> ${detail}`}`);
}

function skip(name, reason) {
  skipped.push({ name, reason });
  console.log(`SKIP  ${name}  (${reason})`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(port, method, rawPath, { headers = {}, body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: rawPath,
        headers: {
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON response
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error(`request timeout: ${method} ${rawPath}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForHealth(port, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}\n${serverLog}`);
    try {
      const res = await request(port, 'GET', '/api/health');
      if (res.status === 200 && res.json?.status === 'ok') return res.json;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`server did not start in time\n${serverLog}`);
}

function startServer({ port, mongoUri }) {
  child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      NEWSPULSE_STATE_DIR: stateDir,
      MONGODB_URI: mongoUri,
      CLIENT_ORIGIN: 'https://allowed.example',
      SITE_URL: 'https://news.example',
      SERVER_URL: 'https://news.example',
      SERVE_CLIENT: 'true',
      SEED_ON_EMPTY: 'false',
      RATE_LIMIT_MAX: '5000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => (serverLog += d.toString()));
  child.stderr.on('data', (d) => (serverLog += d.toString()));
}

async function stopServer() {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function git(args) {
  return spawnSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf8' });
}

function collectFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function hasSecret(text, extra = []) {
  const values = [ENV_CANARY, enrollmentCode, adminSecret, BAD_DB_PASS, BAD_DB_USER, ownerToken, ...extra].filter((v) => v && v.length >= 8);
  return values.some((value) => text.includes(value));
}

function repoSecretValues() {
  const secrets = new Set();
  const adminSecret = path.join(PROJECT_ROOT, 'server', '.admin-secret');
  if (fs.existsSync(adminSecret)) {
    const value = fs.readFileSync(adminSecret, 'utf8').trim();
    if (value.length >= 16) secrets.add(value);
  }
  const enrollment = path.join(PROJECT_ROOT, 'server', '.owner-enrollment');
  if (fs.existsSync(enrollment)) {
    const value = fs.readFileSync(enrollment, 'utf8').trim();
    if (value.length >= 16) secrets.add(value);
  }
  const envFile = path.join(PROJECT_ROOT, 'server', '.env');
  if (fs.existsSync(envFile)) {
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      const value = rawValue.trim();
      if (!value) continue;
      if (key === 'ADMIN_SESSION_SECRET' || key === 'OWNER_ENROLLMENT_TOKEN') {
        if (value.length >= 16) secrets.add(value);
      } else if (key === 'MONGODB_URI' && /mongodb(?:\+srv)?:\/\/[^@\s]+@/i.test(value)) {
        secrets.add(value);
        const creds = value.replace(/^mongodb(?:\+srv)?:\/\//i, '').split('@')[0];
        if (creds && creds.length >= 8) secrets.add(creds);
      }
    }
  }
  return [...secrets];
}

const port = await freePort();
const closedMongoPort = await freePort();
const badMongoUri = `mongodb://127.0.0.1:${closedMongoPort}/newswepsite`;

try {
  // ---------- 1. Repository and deployment file hygiene ----------
  const ignoredPaths = [
    'server/.env',
    '.env',
    '.env.production',
    'server/.env.production',
    'server/.env.local',
    'server/.admin-secret',
    'server/.owner-enrollment',
    'owner-vault.json',
    '.owner-vault.json',
    'admin/owner-vault.json',
    'client/.env.production',
  ];
  const notIgnored = ignoredPaths.filter((p) => git(['check-ignore', '-q', '--no-index', p]).status !== 0);
  check('git ignores all secret env, state and owner vault files', notIgnored.length === 0, notIgnored.join(', '));
  check('git keeps the sanitized env template tracked', git(['check-ignore', '-q', '--no-index', 'server/.env.example']).status !== 0);

  const sensitiveTrackedNames = ['server/.env', '.env', 'server/.admin-secret', 'server/.owner-enrollment', 'owner-vault.json', '.owner-vault.json'];
  const trackedSensitive = git(['ls-files', '--', ...sensitiveTrackedNames]).stdout.trim();
  check('no sensitive file is tracked by git', trackedSensitive === '', trackedSensitive);

  const historyPaths = git(['rev-list', '--objects', '--all'])
    .stdout.split(/\r?\n/)
    .map((line) => line.replace(/^[0-9a-f]+\s+/, ''))
    .filter(Boolean);
  const historySensitive = historyPaths.filter((p) => /(^|\/)(?:\.env|\.admin-secret|\.owner-enrollment|owner-vault\.json|\.owner-vault\.json)$/.test(p));
  check('sensitive files never appear in git history', historySensitive.length === 0, historySensitive.join(', '));

  const repoSecrets = repoSecretValues();
  const trackedFiles = git(['ls-files', '-z']).stdout.split('\0').filter(Boolean);
  const trackedLeaks = [];
  for (const rel of trackedFiles) {
    const full = path.join(PROJECT_ROOT, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size > 20 * 1024 * 1024) continue;
    const bytes = fs.readFileSync(full);
    if (repoSecrets.some((secret) => bytes.includes(Buffer.from(secret)))) trackedLeaks.push(rel);
  }
  check('no tracked file contains a local secret value', trackedLeaks.length === 0, trackedLeaks.join(', '));

  const distLeaks = collectFiles(path.join(PROJECT_ROOT, 'client', 'dist')).filter((file) => {
    const bytes = fs.readFileSync(file);
    if (repoSecrets.some((secret) => bytes.includes(Buffer.from(secret)))) return true;
    return bytes.includes(Buffer.from(ENV_CANARY));
  });
  check('built public client contains no local secrets', distLeaks.length === 0, distLeaks.map((f) => path.relative(PROJECT_ROOT, f)).join(', '));
  const sourceMaps = collectFiles(path.join(PROJECT_ROOT, 'client', 'dist')).filter((file) => file.endsWith('.map'));
  check('public build exposes no source maps', sourceMaps.length === 0, sourceMaps.map((f) => path.relative(PROJECT_ROOT, f)).join(', '));

  // ---------- 2. Isolated production-like server ----------
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    envPath,
    [
      `PORT=${port}`,
      'HOST=127.0.0.1',
      'NODE_ENV=production',
      `MONGODB_URI=${badMongoUri}`,
      'CLIENT_ORIGIN=https://allowed.example',
      'SITE_URL=https://news.example',
      'SERVER_URL=https://news.example',
      'SERVE_CLIENT=true',
      'SEED_ON_EMPTY=false',
      `SECRET_CANARY=${ENV_CANARY}`,
      '',
    ].join('\n'),
    { mode: 0o644 }
  );
  try {
    fs.chmodSync(envPath, 0o644);
  } catch {
    // Windows does not apply POSIX modes
  }

  startServer({ port, mongoUri: badMongoUri });
  const health = await waitForHealth(port);
  check('server starts with the database offline (no test data touched)', health.status === 'ok' && health.db === 'disconnected', JSON.stringify(health));

  if (process.platform === 'win32') {
    skip('POSIX 0600 permissions on state files', 'Windows does not enforce POSIX chmod; Linux code paths set 0600');
  } else {
    const modeOf = (file) => fs.statSync(file).mode & 0o777;
    check('server startup tightens server/.env to 0600', modeOf(envPath) === 0o600, modeOf(envPath).toString(8));
    check('generated server/.owner-enrollment is 0600', fs.existsSync(enrollmentPath) && modeOf(enrollmentPath) === 0o600);
  }

  enrollmentCode = fs.existsSync(enrollmentPath) ? fs.readFileSync(enrollmentPath, 'utf8').trim() : '';
  const adminSecretAtStart = fs.existsSync(adminSecretPath) ? fs.readFileSync(adminSecretPath, 'utf8').trim() : '';
  check('first-run server generates a one-time enrollment code', enrollmentCode.length >= 16);

  // ---------- 3. HTTP exposure of secret files and project folders ----------
  const envBody = fs.readFileSync(envPath, 'utf8');
  const blockedPaths = [
    '/.env',
    '/.admin-secret',
    '/.owner-enrollment',
    '/server/.env',
    '/server/src/config.js',
    '/server/src/index.js',
    '/admin/main.js',
    '/admin/ownerVault.js',
    '/deploy/nginx.conf.example',
    '/docs/NewsPulse-User-Guide-AR.pdf',
    '/node_modules/express/package.json',
    '/server',
    '/admin',
    '/docs',
    '/deploy',
    '/%2e%2e/server/.env',
    '/%2e%2e%2fserver%2f.env',
    '/..%2fserver/.env',
    '/assets/..%2f..%2fserver%2f.env',
    '/%2e%2e/%2e%2e/server/.env',
    '/..%5cserver%5c.env',
    '/%252e%252e/server/.env',
  ];
  const exposureFailures = [];
  for (const rawPath of blockedPaths) {
    const res = await request(port, 'GET', rawPath);
    const leaked = res.text.includes(ENV_CANARY) || res.text.includes(envBody) || hasSecret(res.text) || (adminSecretAtStart && res.text.includes(adminSecretAtStart));
    if (res.status !== 404 || leaked) exposureFailures.push(`${rawPath}=${res.status}${leaked ? ' LEAK' : ''}`);
  }
  check('dotfiles, private folders and traversal paths return 404 without leaking content', exposureFailures.length === 0, exposureFailures.join('; '));
  const malformed = await request(port, 'GET', '/%E0%A4%A');
  check('malformed encoded path is rejected safely', (malformed.status === 400 || malformed.status === 404) && !malformed.text.includes(ENV_CANARY), String(malformed.status));

  // ---------- 4. Public site still works and has correct caching/headers ----------
  const indexRes = await request(port, 'GET', '/');
  const deepRes = await request(port, 'GET', '/article/example-story');
  const categoryRes = await request(port, 'GET', '/category/Markets');
  check('home page is served', indexRes.status === 200 && indexRes.text.includes('<div id="root">'), String(indexRes.status));
  check('SPA routes still fall back to index.html', deepRes.status === 200 && categoryRes.status === 200 && deepRes.text.includes('<div id="root">'));
  check(
    'built HTML ships a strict CSP meta policy',
    indexRes.text.includes('Content-Security-Policy') &&
      indexRes.text.includes("default-src 'self'") &&
      indexRes.text.includes("script-src 'self'") &&
      indexRes.text.includes("object-src 'none'") &&
      !indexRes.text.includes('unsafe-eval') &&
      !/script-src[^;]*unsafe-inline/.test(indexRes.text)
  );
  check(
    'HTML responses carry basic security headers',
    indexRes.headers['x-content-type-options'] === 'nosniff' &&
      indexRes.headers['x-frame-options'] === 'DENY' &&
      indexRes.headers['referrer-policy'] === 'no-referrer' &&
      indexRes.headers['permissions-policy']?.includes('camera=()'),
    JSON.stringify(indexRes.headers)
  );
  check('server hides X-Powered-By', !indexRes.headers['x-powered-by']);

  const assetName = fs.readdirSync(path.join(PROJECT_ROOT, 'client', 'dist', 'assets')).find((name) => name.endsWith('.js'));
  const assetRes = await request(port, 'GET', `/assets/${assetName}`);
  const themeRes = await request(port, 'GET', '/theme-init.js');
  check('hashed assets are served immutable', assetRes.status === 200 && /immutable/i.test(assetRes.headers['cache-control'] || ''), assetRes.headers['cache-control']);
  check('non-hashed public files are revalidated', themeRes.status === 200 && /no-cache/i.test(themeRes.headers['cache-control'] || ''), themeRes.headers['cache-control']);

  // ---------- 5. API headers, CORS and auth boundaries ----------
  const apiHealth = await request(port, 'GET', '/api/health', { headers: { Origin: 'https://allowed.example' } });
  check(
    'API responses are no-store and locked down',
    apiHealth.headers['cache-control'] === 'no-store' &&
      apiHealth.headers['content-security-policy'] === "default-src 'none'; frame-ancestors 'none'" &&
      apiHealth.headers['x-content-type-options'] === 'nosniff' &&
      apiHealth.headers['x-frame-options'] === 'DENY',
    JSON.stringify(apiHealth.headers)
  );
  check('CORS allows the configured origin', apiHealth.headers['access-control-allow-origin'] === 'https://allowed.example');
  const evilApi = await request(port, 'GET', '/api/health', { headers: { Origin: 'https://evil.example' } });
  check('CORS rejects unknown origins', !evilApi.headers['access-control-allow-origin'], String(evilApi.headers['access-control-allow-origin']));
  const preflight = await request(port, 'OPTIONS', '/api/health', {
    headers: {
      Origin: 'https://allowed.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization, Content-Type',
    },
  });
  check(
    'CORS preflight does not allow write methods or Authorization cross-origin',
    !(preflight.headers['access-control-allow-methods'] || '').toUpperCase().includes('POST') &&
      !(preflight.headers['access-control-allow-headers'] || '').toLowerCase().includes('authorization'),
    JSON.stringify([preflight.headers['access-control-allow-methods'], preflight.headers['access-control-allow-headers']])
  );

  const apiNope = await request(port, 'GET', '/api/nope');
  check('unknown API route returns clean JSON 404', apiNope.status === 404 && apiNope.json?.message === 'Route not found' && !apiNope.text.includes('server/src'));
  const unauthUsers = await request(port, 'GET', '/api/studio/users');
  const unauthDb = await request(port, 'POST', '/api/studio/database/test', { body: { uri: MONGO_BASE, database: 'x' } });
  const unauthOwner = await request(port, 'POST', '/api/owner/rotate');
  check('admin/owner endpoints reject requests without a session', unauthUsers.status === 401 && unauthDb.status === 401 && unauthOwner.status === 401, JSON.stringify([unauthUsers.status, unauthDb.status, unauthOwner.status]));

  const badJson = await request(port, 'POST', '/api/auth/login', { body: '{' });
  check('malformed JSON returns 400 without stack trace', badJson.status === 400 && !/at\s+\w+\s+\(|node_modules|server\\src|server\/src/.test(badJson.text), badJson.text.slice(0, 160));

  // ---------- 6. Owner enrollment and redaction checks ----------
  const statusBefore = await request(port, 'GET', '/api/owner/status');
  check(
    'owner status before enrollment does not expose the enrollment code or secret',
    statusBefore.status === 200 &&
      statusBefore.json?.enrolled === false &&
      statusBefore.json?.enrollmentOpen === true &&
      !hasSecret(statusBefore.text) &&
      !/enrollmentToken|secret/i.test(Object.keys(statusBefore.json || {}).join(' ')),
    JSON.stringify(statusBefore.json)
  );

  await createVault(vaultDir, { username: OWNER_USER, password: OWNER_PASS }, null);
  const unlocked = await unlockVault(vaultDir, OWNER_PASS, null);
  ownerPublicKey = unlocked.publicKey;
  const enroll = await request(port, 'POST', '/api/owner/enroll', {
    body: { token: enrollmentCode, publicKey: unlocked.publicKey, username: OWNER_USER },
  });
  check(
    'owner enrolls with the desktop vault key',
    enroll.status === 201 && enroll.json?.owner?.username === OWNER_USER && !enroll.text.includes(enrollmentCode) && !enroll.text.includes('PRIVATE KEY'),
    JSON.stringify({ status: enroll.status, body: enroll.text.slice(0, 200) })
  );
  check('enrollment file is removed after owner registration', !fs.existsSync(enrollmentPath));

  const challenge = await request(port, 'GET', '/api/owner/challenge');
  const signature = signOwnerChallenge(unlocked.privateKey, challenge.json.challenge);
  const login = await request(port, 'POST', '/api/owner/session', { body: { challenge: challenge.json.challenge, signature } });
  ownerToken = login.json?.token || '';
  check('owner signs in with challenge/response and receives a session token', login.status === 200 && login.json?.user?.role === 'owner' && ownerToken.length > 20);

  adminSecret = fs.existsSync(adminSecretPath) ? fs.readFileSync(adminSecretPath, 'utf8').trim() : '';
  check('session signing secret is generated and persisted for later restarts', adminSecret.length >= 32);
  if (process.platform !== 'win32') {
    const modeOf = (file) => fs.statSync(file).mode & 0o777;
    check('generated server/.admin-secret is 0600', modeOf(adminSecretPath) === 0o600, modeOf(adminSecretPath).toString(8));
  }

  const bootstrap = await request(port, 'GET', '/api/studio/bootstrap', { token: ownerToken });
  const settingsUri = bootstrap.json?.settings?.uri || '';
  check(
    'owner settings never return database credentials or env contents',
    bootstrap.status === 200 &&
      settingsUri === `mongodb://127.0.0.1:${closedMongoPort}` &&
      !hasSecret(bootstrap.text),
    JSON.stringify({ status: bootstrap.status, uri: settingsUri })
  );

  const credentialedTarget = `mongodb://${BAD_DB_USER}:${BAD_DB_PASS}@127.0.0.1:${closedMongoPort}/`;
  const failedProbe = await request(port, 'POST', '/api/studio/database/test', {
    token: ownerToken,
    body: { uri: credentialedTarget, database: 'probe_db' },
  });
  check(
    'failed database test redacts embedded credentials',
    failedProbe.status === 400 &&
      !failedProbe.text.includes(BAD_DB_PASS) &&
      !failedProbe.text.includes(BAD_DB_USER) &&
      !failedProbe.text.includes(ENV_CANARY),
    failedProbe.text.slice(0, 200)
  );

  const okProbeDb = `np_deploy_probe_${SUFFIX}`;
  const okProbe = await request(port, 'POST', '/api/studio/database/test', {
    token: ownerToken,
    body: { uri: MONGO_BASE, database: okProbeDb },
  });
  check(
    'successful database test reports only a redacted server URI',
    okProbe.status === 200 &&
      okProbe.json?.database === okProbeDb &&
      okProbe.json?.serverUri === MONGO_BASE &&
      !okProbe.text.includes(BAD_DB_PASS) &&
      !okProbe.text.includes(ENV_CANARY),
    JSON.stringify({ status: okProbe.status, serverUri: okProbe.json?.serverUri, message: okProbe.json?.message })
  );
  check(
    'server logs contain no secrets or vault material',
    !hasSecret(serverLog),
    'found sensitive value in server log'
  );
} catch (err) {
  check('scenario runner completed without unexpected errors', false, err.message);
  console.error(err.stack || err);
} finally {
  await stopServer();
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${skipped.length ? `, ${skipped.length} skipped` : ''}`);
if (failed.length) process.exit(1);
