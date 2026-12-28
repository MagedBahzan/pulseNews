// Verifies owner sign-in, registration and recovery when the website MongoDB database is lost,
// dropped, or unreachable at server startup.
// Run from server/: node test/verify-db-loss.mjs
// Override the MongoDB host with NEWSPULSE_TEST_MONGO_BASE (default mongodb://127.0.0.1:27017).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { createVault, unlockVault, signOwnerChallenge, deleteVault, vaultExists } from '../../admin/ownerVault.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(__dirname, '..', 'src', 'index.js');
const MONGO_BASE = (process.env.NEWSPULSE_TEST_MONGO_BASE || 'mongodb://127.0.0.1:27017').replace(/\/+$/, '');
const suffix = crypto.randomBytes(4).toString('hex');
const DB1 = `np_dbloss_${suffix}_a`;
const DB2 = `np_dbloss_${suffix}_b`;
const OWNER_USER = 'owner1';
const OWNER_PASS = 'OwnerStrong!234';
const MEMBER_PASS = 'MemberStrong!234';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'np-dbloss-'));
const results = [];
const children = new Set();
let seq = 0;

function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : `  -> ${detail}`}`);
}

const makeDir = (label) => {
  const dir = path.join(tmpRoot, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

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

function startServer({ port, stateDir, mongoUri, seedOnEmpty = false }) {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      NEWSPULSE_STATE_DIR: stateDir,
      MONGODB_URI: mongoUri,
      ADMIN_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      SEED_ON_EMPTY: String(seedOnEmpty),
      SERVE_CLIENT: 'false',
      RATE_LIMIT_MAX: '5000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.log = '';
  child.stdout.on('data', (d) => (child.log += d.toString()));
  child.stderr.on('data', (d) => (child.log += d.toString()));
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}

async function waitForHealth(child, base, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}\n${child.log}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return res.json();
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`server did not start in time\n${child.log}`);
}

async function stopServer(child) {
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

async function req(base, method, pathname, { token, body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON body
  }
  return { status: res.status, data };
}

async function createOwnerVault(vaultDir, username = OWNER_USER, password = OWNER_PASS) {
  await createVault(vaultDir, { username, password }, null);
  return unlockVault(vaultDir, password, null);
}

async function ownerLogin(base, vaultDir, password = OWNER_PASS) {
  const unlocked = await unlockVault(vaultDir, password, null);
  const challenge = await req(base, 'GET', '/api/owner/challenge');
  if (!challenge.data?.challenge) return challenge;
  const signature = signOwnerChallenge(unlocked.privateKey, challenge.data.challenge);
  return req(base, 'POST', '/api/owner/session', { body: { challenge: challenge.data.challenge, signature } });
}

const articleBody = () => ({
  title: 'Owner recovery verification article',
  slug: `recovery-${crypto.randomBytes(4).toString('hex')}`,
  summary: 'A short summary used for recovery verification.',
  content: 'This is the body of the recovery verification article. '.repeat(3),
  category: 'Markets',
  author: 'Owner',
  image: 'https://example.com/cover.jpg',
  gallery: [{ url: 'https://example.com/gallery.jpg', caption: 'Gallery' }],
  tags: ['recovery', 'markets'],
});

async function dropDatabase(name) {
  const conn = await mongoose.createConnection(`${MONGO_BASE}/${name}`, { serverSelectionTimeoutMS: 4000 }).asPromise();
  try {
    await conn.dropDatabase();
  } finally {
    await conn.close().catch(() => {});
  }
}

const stateA = makeDir('state-a');
const vaultA = makeDir('vault-a');
const stateB = makeDir('state-b');
const vaultB = makeDir('vault-b');
const badMongoUri = `mongodb://127.0.0.1:${await freePort()}/newswepsite`;
let serverA;
let serverB;
let serverC;
let serverD;
let serverE;

try {
  // ---------- A. existing owner + database dropped while the server stays running ----------
  const portA = await freePort();
  const baseA = `http://127.0.0.1:${portA}`;
  serverA = startServer({ port: portA, stateDir: stateA, mongoUri: `${MONGO_BASE}/${DB1}` });
  const healthA = await waitForHealth(serverA, baseA);
  check('server starts connected to the website database', healthA.status === 'ok' && healthA.db === 'connected', JSON.stringify(healthA));

  const enrollmentCode = fs.readFileSync(path.join(stateA, '.owner-enrollment'), 'utf8').trim();
  const ownerVault = await createOwnerVault(vaultA);
  const enroll = await req(baseA, 'POST', '/api/owner/enroll', {
    body: { token: enrollmentCode, publicKey: ownerVault.publicKey, username: OWNER_USER },
  });
  check('owner registers once with the desktop vault', enroll.status === 201 && enroll.data?.owner?.username === OWNER_USER, JSON.stringify(enroll.data));
  check('enrollment code is removed after owner registration', !fs.existsSync(path.join(stateA, '.owner-enrollment')));

  const loginBefore = await ownerLogin(baseA, vaultA);
  check('owner signs in with the vault before any data loss', loginBefore.status === 200 && loginBefore.data?.user?.role === 'owner');
  const ownerToken = loginBefore.data.token;

  const modCreate = await req(baseA, 'POST', '/api/studio/users', { token: ownerToken, body: { username: 'mod1', password: MEMBER_PASS, role: 'moderator' } });
  const writerCreate = await req(baseA, 'POST', '/api/studio/users', { token: ownerToken, body: { username: 'writer1', password: MEMBER_PASS, role: 'writer' } });
  const writerLoginBefore = await req(baseA, 'POST', '/api/auth/login', { body: { username: 'writer1', password: MEMBER_PASS } });
  const articleBefore = await req(baseA, 'POST', '/api/studio/articles', { token: ownerToken, body: { article: articleBody() } });
  check(
    'team members and content exist before the database is lost',
    modCreate.status === 201 && writerCreate.status === 201 && writerLoginBefore.status === 200 && articleBefore.status === 201,
    JSON.stringify([modCreate.status, writerCreate.status, writerLoginBefore.status, articleBefore.status])
  );
  const oldWriterToken = writerLoginBefore.data.token;

  // Simulate losing the entire website database (dropped while the server is still running).
  await dropDatabase(DB1);

  const statusAfterDrop = await req(baseA, 'GET', '/api/owner/status');
  check('owner enrollment survives website database loss', statusAfterDrop.data?.enrolled === true && statusAfterDrop.data?.enrollmentOpen === false, JSON.stringify(statusAfterDrop.data));

  const loginAfterDrop = await ownerLogin(baseA, vaultA);
  check('owner does not need to re-register: vault sign-in still succeeds after database loss', loginAfterDrop.status === 200 && loginAfterDrop.data?.user?.role === 'owner', JSON.stringify(loginAfterDrop.data));
  const ownerTokenAfterDrop = loginAfterDrop.data.token;

  const bootAfterDrop = await req(baseA, 'GET', '/api/studio/bootstrap', { token: ownerTokenAfterDrop });
  check(
    'owner dashboard boots on the empty recreated database',
    bootAfterDrop.status === 200 && bootAfterDrop.data?.status?.connected === true && bootAfterDrop.data?.status?.database === DB1 && bootAfterDrop.data?.status?.articles === 0,
    JSON.stringify(bootAfterDrop.data?.status)
  );
  const usersAfterDrop = await req(baseA, 'GET', '/api/studio/users', { token: ownerTokenAfterDrop });
  check(
    'team accounts are gone with the database while the protected owner remains available',
    usersAfterDrop.status === 200 && usersAfterDrop.data?.items?.length === 0 && usersAfterDrop.data?.owner?.protected === true,
    JSON.stringify(usersAfterDrop.data)
  );
  const oldWriterLogin = await req(baseA, 'POST', '/api/auth/login', { body: { username: 'writer1', password: MEMBER_PASS } });
  const oldWriterSession = await req(baseA, 'GET', '/api/studio/bootstrap', { token: oldWriterToken });
  check('old team credentials and sessions no longer work after database loss', oldWriterLogin.status === 401 && oldWriterSession.status === 401, JSON.stringify([oldWriterLogin.status, oldWriterSession.status]));

  const newMod = await req(baseA, 'POST', '/api/studio/users', { token: ownerTokenAfterDrop, body: { username: 'mod-new', password: MEMBER_PASS, role: 'moderator' } });
  const newWriter = await req(baseA, 'POST', '/api/studio/users', { token: ownerTokenAfterDrop, body: { username: 'writer-new', password: MEMBER_PASS, role: 'writer' } });
  const newWriterLogin = await req(baseA, 'POST', '/api/auth/login', { body: { username: 'writer-new', password: MEMBER_PASS } });
  check('owner recreates team accounts on the recovered database', newMod.status === 201 && newWriter.status === 201 && newWriterLogin.status === 200, JSON.stringify([newMod.status, newWriter.status, newWriterLogin.status]));

  const articleAfterDrop = await req(baseA, 'POST', '/api/studio/articles', { token: ownerTokenAfterDrop, body: { article: articleBody() } });
  const publicAfterDrop = await req(baseA, 'GET', '/api/articles');
  check('owner publishes content again after the database is recreated', articleAfterDrop.status === 201 && publicAfterDrop.status === 200 && publicAfterDrop.data?.total === 1, JSON.stringify([articleAfterDrop.status, publicAfterDrop.data?.total]));
  await stopServer(serverA);

  // ---------- B. server restarts while MongoDB is unreachable ----------
  const portB = await freePort();
  const baseB = `http://127.0.0.1:${portB}`;
  serverB = startServer({ port: portB, stateDir: stateA, mongoUri: badMongoUri });
  const healthB = await waitForHealth(serverB, baseB);
  check('server still starts when MongoDB is unreachable', healthB.status === 'ok' && healthB.db === 'disconnected', JSON.stringify(healthB));

  const statusB = await req(baseB, 'GET', '/api/owner/status');
  check('owner remains enrolled on the restarted server with the database offline', statusB.data?.enrolled === true && statusB.data?.ownerName === OWNER_USER, JSON.stringify(statusB.data));

  const loginB = await ownerLogin(baseB, vaultA);
  check('owner signs in from the vault while the database is offline', loginB.status === 200 && loginB.data?.user?.role === 'owner', JSON.stringify(loginB.data));
  const ownerTokenB = loginB.data.token;

  const bootB = await req(baseB, 'GET', '/api/studio/bootstrap', { token: ownerTokenB });
  check(
    'owner dashboard reports the database offline with recovery settings attached',
    bootB.status === 200 && bootB.data?.status?.connected === false && Boolean(bootB.data?.status?.error) && Boolean(bootB.data?.settings?.uri),
    JSON.stringify(bootB.data?.status)
  );

  const dbTestB = await req(baseB, 'POST', '/api/studio/database/test', { token: ownerTokenB, body: { uri: MONGO_BASE, database: DB1 } });
  check('owner can test a working database target while offline', dbTestB.status === 200 && dbTestB.data?.database === DB1, JSON.stringify(dbTestB.data));

  const dbSaveB = await req(baseB, 'PUT', '/api/studio/database', { token: ownerTokenB, body: { uri: MONGO_BASE, database: DB1 } });
  check(
    'owner connects the server to the working database without restarting it',
    dbSaveB.status === 200 && dbSaveB.data?.status?.connected === true && dbSaveB.data?.status?.database === DB1 && dbSaveB.data?.status?.articles === 1,
    JSON.stringify(dbSaveB.data?.status)
  );
  const bootBAfter = await req(baseB, 'GET', '/api/studio/bootstrap', { token: ownerTokenB });
  check('owner session stays valid after reconnecting the database', bootBAfter.status === 200 && bootBAfter.data?.status?.connected === true);
  const envAfterB = fs.readFileSync(path.join(stateA, '.env'), 'utf8');
  check('reconnected database is persisted in server/.env', envAfterB.includes(`MONGODB_URI=${MONGO_BASE}/${DB1}`) && envAfterB.includes('OWNER_PUBLIC_KEY=') && envAfterB.includes(`OWNER_NAME=${OWNER_USER}`));
  const modAfterReconnect = await req(baseB, 'POST', '/api/studio/users', { token: ownerTokenB, body: { username: 'mod-reconnect', password: MEMBER_PASS, role: 'moderator' } });
  check('owner can recreate users after reconnecting the database', modAfterReconnect.status === 201, JSON.stringify(modAfterReconnect.data));
  await stopServer(serverB);

  // ---------- C. fresh server with no owner and no reachable database ----------
  const portC = await freePort();
  const baseC = `http://127.0.0.1:${portC}`;
  serverC = startServer({ port: portC, stateDir: stateB, mongoUri: badMongoUri, seedOnEmpty: true });
  const healthC = await waitForHealth(serverC, baseC);
  check('fresh server starts without a reachable database', healthC.status === 'ok' && healthC.db === 'disconnected', JSON.stringify(healthC));

  const statusC = await req(baseC, 'GET', '/api/owner/status');
  check('owner registration is open without any database', statusC.data?.enrolled === false && statusC.data?.enrollmentOpen === true, JSON.stringify(statusC.data));
  const freshCode = fs.readFileSync(path.join(stateB, '.owner-enrollment'), 'utf8').trim();
  const freshVault = await createOwnerVault(vaultB);
  const enrollC = await req(baseC, 'POST', '/api/owner/enroll', { body: { token: freshCode, publicKey: freshVault.publicKey, username: OWNER_USER } });
  check('owner can register the account while the database is offline', enrollC.status === 201, JSON.stringify(enrollC.data));
  const loginC = await ownerLogin(baseC, vaultB);
  check('registered owner signs in while the database is offline', loginC.status === 200 && loginC.data?.user?.role === 'owner');
  const ownerTokenC = loginC.data.token;

  const bootC = await req(baseC, 'GET', '/api/studio/bootstrap', { token: ownerTokenC });
  check('new owner can open the database settings while offline', bootC.status === 200 && bootC.data?.status?.connected === false && Boolean(bootC.data?.settings?.uri), JSON.stringify(bootC.data?.status));

  const saveC = await req(baseC, 'PUT', '/api/studio/database', { token: ownerTokenC, body: { uri: MONGO_BASE, database: DB2 } });
  check('new owner connects a brand new database and starts working', saveC.status === 200 && saveC.data?.status?.connected === true && saveC.data?.status?.database === DB2 && saveC.data?.status?.articles === 0, JSON.stringify(saveC.data?.status));
  const firstMod = await req(baseC, 'POST', '/api/studio/users', { token: ownerTokenC, body: { username: 'first-mod', password: MEMBER_PASS, role: 'moderator' } });
  const firstModLogin = await req(baseC, 'POST', '/api/auth/login', { body: { username: 'first-mod', password: MEMBER_PASS } });
  check('new owner creates the first team account on the new database', firstMod.status === 201 && firstModLogin.status === 200, JSON.stringify([firstMod.status, firstModLogin.status]));
  await stopServer(serverC);

  // ---------- D. local vault lost: server-side enrollment reset is the only recovery ----------
  deleteVault(vaultA);
  check('simulated loss of the desktop owner vault file', !vaultExists(vaultA));

  const portD = await freePort();
  const baseD = `http://127.0.0.1:${portD}`;
  serverD = startServer({ port: portD, stateDir: stateA, mongoUri: `${MONGO_BASE}/${DB1}` });
  await waitForHealth(serverD, baseD);
  const statusD = await req(baseD, 'GET', '/api/owner/status');
  const newVaultD = await createOwnerVault(makeDir('vault-d'), OWNER_USER, OWNER_PASS);
  const enrollD = await req(baseD, 'POST', '/api/owner/enroll', { body: { token: 'any-code-0000000000', publicKey: newVaultD.publicKey, username: OWNER_USER } });
  check('lost vault cannot simply re-enroll while the server still trusts the old owner key', statusD.data?.enrolled === true && statusD.data?.enrollmentOpen === false && enrollD.status === 409, JSON.stringify([statusD.data, enrollD.status]));
  await stopServer(serverD);

  // Server-side recovery (documented procedure): remove OWNER_PUBLIC_KEY / OWNER_NAME from server/.env and restart.
  const envPath = path.join(stateA, '.env');
  const cleanedEnv = fs
    .readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^OWNER_(PUBLIC_KEY|NAME)=/.test(line))
    .join('\n');
  fs.writeFileSync(envPath, cleanedEnv.endsWith('\n') ? cleanedEnv : `${cleanedEnv}\n`);

  const portE = await freePort();
  const baseE = `http://127.0.0.1:${portE}`;
  serverE = startServer({ port: portE, stateDir: stateA, mongoUri: `${MONGO_BASE}/${DB1}` });
  await waitForHealth(serverE, baseE);
  const statusE = await req(baseE, 'GET', '/api/owner/status');
  check('clearing the owner enrollment on the server reopens one-time owner registration', statusE.data?.enrolled === false && statusE.data?.enrollmentOpen === true, JSON.stringify(statusE.data));
  const recoveryCode = fs.readFileSync(path.join(stateA, '.owner-enrollment'), 'utf8').trim();
  const vaultDirE = makeDir('vault-e');
  const recoveryVault = await createOwnerVault(vaultDirE);
  const enrollE = await req(baseE, 'POST', '/api/owner/enroll', { body: { token: recoveryCode, publicKey: recoveryVault.publicKey, username: OWNER_USER } });
  const loginE = await ownerLogin(baseE, vaultDirE);
  const bootE = loginE.status === 200 ? await req(baseE, 'GET', '/api/studio/bootstrap', { token: loginE.data.token }) : { status: 0 };
  check('owner re-registers and signs in after the server enrollment reset', enrollE.status === 201 && loginE.status === 200 && bootE.data?.status?.connected === true, JSON.stringify([enrollE.status, loginE.status, bootE.data?.status?.connected]));
  await stopServer(serverE);
} catch (err) {
  check('scenario runner completed without unexpected errors', false, err.message);
  console.error(err.stack || err);
} finally {
  for (const child of [...children]) {
    await stopServer(child);
  }
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  for (const name of [DB1, DB2]) {
    try {
      await dropDatabase(name);
    } catch {
      // ignore cleanup errors
    }
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
