// End-to-end security verification for the website server.
// Run from server/: node test/verify-security.mjs   (requires a local MongoDB on 127.0.0.1:27017)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { hashPassword } from '../src/passwords.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(__dirname, '..', 'src', 'index.js');
// Override with NEWSPULSE_TEST_MONGO_BASE when the local MongoDB listens on a non-default port.
const MONGO_BASE = (process.env.NEWSPULSE_TEST_MONGO_BASE || 'mongodb://127.0.0.1:27017').replace(/\/+$/, '');
const suffix = crypto.randomBytes(4).toString('hex');
const DB1 = `np_verify_${suffix}_a`;
const DB2 = `np_verify_${suffix}_b`;
const PORT = 5200 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-state-'));
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : `  -> ${detail}`}`);
}

async function req(method, pathname, { token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // ignore non-json
  }
  return { status: res.status, data, headers: res.headers };
}

async function waitForServer(child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start in time');
}

function newOwnerKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey,
  };
}

function signChallenge(privateKey, challenge) {
  return crypto.sign(null, Buffer.from(`newspulse-owner-login:${challenge}`, 'utf8'), privateKey).toString('base64url');
}

async function ownerLogin(key) {
  const ch = await req('GET', '/api/owner/challenge');
  const sig = signChallenge(key.privateKey, ch.data.challenge);
  return req('POST', '/api/owner/session', { body: { challenge: ch.data.challenge, signature: sig } });
}

const articleBody = (extra = {}) => ({
  title: 'Verification headline about markets',
  slug: `verify-article-${crypto.randomBytes(3).toString('hex')}`,
  summary: 'A short summary used for verification purposes.',
  content: 'This is the body of the verification article. '.repeat(3),
  category: 'Markets',
  author: 'Verifier',
  image: 'https://example.com/cover.jpg',
  gallery: [{ url: 'https://example.com/gallery.jpg', caption: 'Gallery' }],
  tags: ['verify', 'markets'],
  ...extra,
});

const child = spawn(process.execPath, [SERVER_ENTRY], {
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    NEWSPULSE_STATE_DIR: stateDir,
    MONGODB_URI: `${MONGO_BASE}/${DB1}`,
    ADMIN_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    SEED_ON_EMPTY: 'false',
    SERVE_CLIENT: 'false',
    RATE_LIMIT_MAX: '5000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d.toString()));
child.stderr.on('data', (d) => (serverLog += d.toString()));

try {
  await waitForServer(child);

  // ---------- owner enrollment ----------
  const ownerKey = newOwnerKey();
  const status0 = await req('GET', '/api/owner/status');
  check('fresh server reports owner enrollment open', status0.data?.enrolled === false && status0.data?.enrollmentOpen === true);
  const enrollCode = fs.readFileSync(path.join(stateDir, '.owner-enrollment'), 'utf8').trim();
  check('enrollment code file exists', enrollCode.length >= 16);

  const badEnroll = await req('POST', '/api/owner/enroll', { body: { token: 'wrong-code-000000', publicKey: ownerKey.publicKey, username: 'owner1' } });
  check('enrollment rejects wrong code', badEnroll.status === 403);
  const enroll = await req('POST', '/api/owner/enroll', { body: { token: enrollCode, publicKey: ownerKey.publicKey, username: 'owner1' } });
  check('owner enrollment succeeds', enroll.status === 201 && enroll.data?.owner?.username === 'owner1', JSON.stringify(enroll.data));
  const envText1 = fs.readFileSync(path.join(stateDir, '.env'), 'utf8');
  check('server env stores only owner public key + name', envText1.includes('OWNER_PUBLIC_KEY=') && envText1.includes('OWNER_NAME=owner1') && !envText1.includes('PRIVATE'));
  check('enrollment code file removed after enrollment', !fs.existsSync(path.join(stateDir, '.owner-enrollment')));
  const secondEnroll = await req('POST', '/api/owner/enroll', { body: { token: enrollCode, publicKey: newOwnerKey().publicKey, username: 'owner2' } });
  check('second owner enrollment is refused (single owner)', secondEnroll.status === 409, JSON.stringify(secondEnroll.data));

  const ownerSession = await ownerLogin(ownerKey);
  check('owner login via challenge signature succeeds', ownerSession.status === 200 && ownerSession.data?.user?.role === 'owner' && ownerSession.data?.token, JSON.stringify(ownerSession.data));
  const ownerToken = ownerSession.data.token;
  const owner2 = await ownerLogin(ownerKey);
  const ownerToken2 = owner2.data.token;

  const badChallenge = await req('POST', '/api/owner/session', { body: { challenge: 'not-real', signature: 'x' } });
  check('unknown challenge is rejected', badChallenge.status === 401);
  const ch = await req('GET', '/api/owner/challenge');
  const wrongSig = await req('POST', '/api/owner/session', { body: { challenge: ch.data.challenge, signature: Buffer.from('wrong').toString('base64url') } });
  check('wrong owner signature is rejected', wrongSig.status === 401);
  const replay = await req('POST', '/api/owner/session', { body: { challenge: ch.data.challenge, signature: signChallenge(ownerKey.privateKey, ch.data.challenge) } });
  check('challenge cannot be reused after a failed attempt', replay.status === 401);

  const bootOwner = await req('GET', '/api/studio/bootstrap', { token: ownerToken });
  check('owner bootstrap returns status and settings', bootOwner.status === 200 && bootOwner.data?.user?.role === 'owner' && bootOwner.data?.settings?.database === DB1, JSON.stringify(bootOwner.data));
  check('owner bootstrap never exposes MONGODB_URI credentials', !JSON.stringify(bootOwner.data).includes(MONGO_BASE + '/'));

  // ---------- team members: no owner role assignable, not stored in DB ----------
  const ownerRoleAttempt = await req('POST', '/api/studio/users', { token: ownerToken, body: { username: 'fakeowner', password: 'Str0ngPass!234', role: 'owner' } });
  check('owner role cannot be assigned via API', ownerRoleAttempt.status === 400, JSON.stringify(ownerRoleAttempt.data));
  const modCreate = await req('POST', '/api/studio/users', { token: ownerToken, body: { username: 'mod1', password: 'Str0ngPass!234', role: 'moderator' } });
  check('owner creates moderator', modCreate.status === 201 && modCreate.data?.role === 'moderator', JSON.stringify(modCreate.data));
  const writerCreate = await req('POST', '/api/studio/users', { token: ownerToken, body: { username: 'writer1', password: 'Str0ngPass!234', role: 'writer' } });
  check('owner creates writer', writerCreate.status === 201 && writerCreate.data?.role === 'writer', JSON.stringify(writerCreate.data));
  const usersList = await req('GET', '/api/studio/users', { token: ownerToken });
  check('user list contains only moderator/writer', usersList.status === 200 && usersList.data.items.every((u) => ['moderator', 'writer'].includes(u.role)));

  const modLogin = await req('POST', '/api/auth/login', { body: { username: 'mod1', password: 'Str0ngPass!234' } });
  const writerLogin = await req('POST', '/api/auth/login', { body: { username: 'writer1', password: 'Str0ngPass!234' } });
  check('moderator and writer can sign in', modLogin.status === 200 && writerLogin.status === 200 && modLogin.data?.user?.role === 'moderator' && writerLogin.data?.user?.role === 'writer');
  const modToken = modLogin.data.token;
  const writerToken = writerLogin.data.token;

  const badLogin = await req('POST', '/api/auth/login', { body: { username: 'mod1', password: 'WrongPass999' } });
  check('wrong password is rejected with generic error', badLogin.status === 401 && badLogin.data?.message === 'Invalid username or password.', JSON.stringify(badLogin.data));

  // ---------- article RBAC + moderation ----------
  const writerCreate1 = await req('POST', '/api/studio/articles', { token: writerToken, body: { article: articleBody({ title: 'Writer pending story' }) } });
  check('writer creates a pending article', writerCreate1.status === 201 && writerCreate1.data?.status === 'pending', JSON.stringify(writerCreate1.data));
  const pendingId = writerCreate1.data.id;
  const publicBefore = await req('GET', '/api/articles');
  check('pending article is hidden from public list', publicBefore.status === 200 && publicBefore.data.articles.length === 0);
  const publicSlugBefore = await req('GET', `/api/articles/${writerCreate1.data.slug}`);
  check('pending article slug is hidden from public', publicSlugBefore.status === 404);

  const modList = await req('GET', '/api/studio/articles?status=needs_review', { token: modToken });
  check('moderator sees pending article in review queue', modList.status === 200 && modList.data.items.some((i) => i.id === pendingId));
  const approve1 = await req('POST', `/api/studio/articles/${pendingId}/approve`, { token: modToken });
  check('moderator approves pending article', approve1.status === 200 && approve1.data?.status === 'published');
  const publicAfter = await req('GET', '/api/articles');
  check('published article appears publicly', publicAfter.status === 200 && publicAfter.data.articles.length === 1);
  check('public list projection excludes moderation fields', publicAfter.status === 200 && !('createdBy' in publicAfter.data.articles[0]) && !('submittedBy' in publicAfter.data.articles[0]) && !('status' in publicAfter.data.articles[0]) && !('pendingRevision' in publicAfter.data.articles[0]), JSON.stringify(publicAfter.data.articles[0]));
  const publicDetail = await req('GET', `/api/articles/${writerCreate1.data.slug}`);
  check('public detail projection excludes moderation fields', publicDetail.status === 200 && publicDetail.data.article?.content && !('rejectionReason' in publicDetail.data.article) && !('reviewedBy' in publicDetail.data.article));

  const writerRevise = await req('PUT', `/api/studio/articles/${pendingId}`, { token: writerToken, body: { article: articleBody({ title: 'Writer revised story', slug: writerCreate1.data.slug }) } });
  check('writer editing a published article queues a pending revision', writerRevise.status === 200 && Boolean(writerRevise.data?.pendingRevision));
  const modApproveRev = await req('POST', `/api/studio/articles/${pendingId}/approve`, { token: modToken });
  check('moderator approves pending revision', modApproveRev.status === 200 && modApproveRev.data?.title === 'Writer revised story' && !modApproveRev.data?.pendingRevision);

  const writerDelete = await req('DELETE', `/api/studio/articles/${pendingId}`, { token: writerToken });
  check('writer cannot delete articles', writerDelete.status === 403);
  const modDelete = await req('DELETE', `/api/studio/articles/${pendingId}`, { token: modToken });
  check('moderator cannot delete articles (owner only)', modDelete.status === 403);
  const modOtherArticle = await req('POST', '/api/studio/articles', { token: modToken, body: { article: articleBody({ title: 'Moderator direct story' }) } });
  check('moderator creates and publishes directly', modOtherArticle.status === 201 && modOtherArticle.data?.status === 'published');
  const modFeature = await req('PUT', `/api/studio/articles/${modOtherArticle.data.id}`, { token: modToken, body: { article: articleBody({ title: 'Moderator featured story', slug: modOtherArticle.data.slug, featured: true, publishedAt: new Date().toISOString() }) } });
  check('moderator edit updates published article', modFeature.status === 200 && modFeature.data?.featured === true);
  const ownerDelete = await req('DELETE', `/api/studio/articles/${modOtherArticle.data.id}`, { token: ownerToken });
  check('owner can delete articles', ownerDelete.status === 200);

  const writerUsers = await req('GET', '/api/studio/users', { token: writerToken });
  const modUsers = await req('GET', '/api/studio/users', { token: modToken });
  check('writer and moderator cannot manage users', writerUsers.status === 403 && modUsers.status === 403);
  const modDb = await req('PUT', '/api/studio/database', { token: modToken, body: { uri: MONGO_BASE, database: DB1 } });
  check('moderator cannot change database settings', modDb.status === 403);
  const modSelfEscalate = await req('PATCH', `/api/studio/users/${modLogin.data.user.id}`, { token: modToken, body: { role: 'owner' } });
  check('member cannot escalate own role', modSelfEscalate.status === 403);

  // writer isolation: second writer cannot read first writer's article
  const writer2Create = await req('POST', '/api/studio/users', { token: ownerToken, body: { username: 'writer2', password: 'Str0ngPass!234', role: 'writer' } });
  const writer2Login = await req('POST', '/api/auth/login', { body: { username: 'writer2', password: 'Str0ngPass!234' } });
  const writer2 = writer2Login.data.token;
  const writer2List = await req('GET', '/api/studio/articles', { token: writer2 });
  const writer2Get = await req('GET', `/api/studio/articles/${pendingId}`, { token: writer2 });
  check('writer only sees own articles', writer2Create.status === 201 && writer2List.status === 200 && writer2List.data.items.length === 0 && writer2Get.status === 403);

  // ---------- owner account is permanent; members can never modify user account data ----------
  const ownerAccountId = ownerSession.data.user.id;
  const protectedAttempts = [
    ['role change', 'PATCH', `/api/studio/users/${encodeURIComponent(ownerAccountId)}`, { role: 'writer' }],
    ['disable', 'PATCH', `/api/studio/users/${encodeURIComponent(ownerAccountId)}`, { active: false }],
    ['password reset', 'POST', `/api/studio/users/${encodeURIComponent(ownerAccountId)}/reset-password`, { newPassword: 'OwnerReset!234' }],
    ['delete', 'DELETE', `/api/studio/users/${encodeURIComponent(ownerAccountId)}`, undefined],
  ];
  const protectedFailures = [];
  for (const [label, method, pathname, body] of protectedAttempts) {
    const r = await req(method, pathname, { token: ownerToken, body });
    if (r.status !== 403 || !/owner account cannot be modified/i.test(r.data?.message || '')) {
      protectedFailures.push(`${label}: ${r.status} ${r.data?.message || ''}`);
    }
  }
  check('owner account cannot be role-changed, disabled, password-reset or deleted', protectedFailures.length === 0, protectedFailures.join('; '));
  const ownerList = await req('GET', '/api/studio/users', { token: ownerToken });
  check(
    'user list marks the owner as a protected entry outside editable members',
    ownerList.status === 200 && ownerList.data?.owner?.protected === true && ownerList.data.owner.role === 'owner' && ownerList.data.items.every((u) => u.role === 'moderator' || u.role === 'writer'),
    JSON.stringify(ownerList.data?.owner)
  );

  const targetId = writer2Create.data.id;
  const memberMutationAttempts = [
    ['role change', 'PATCH', `/api/studio/users/${targetId}`, { role: 'moderator' }],
    ['disable', 'PATCH', `/api/studio/users/${targetId}`, { active: false }],
    ['password reset', 'POST', `/api/studio/users/${targetId}/reset-password`, { newPassword: 'HackedPass!234' }],
    ['delete', 'DELETE', `/api/studio/users/${targetId}`, undefined],
    ['create', 'POST', '/api/studio/users', { username: 'intruder1', password: 'Str0ngPass!234', role: 'moderator' }],
  ];
  const memberMutationFailures = [];
  for (const [label, method, pathname, body] of memberMutationAttempts) {
    const asWriter = await req(method, pathname, { token: writerToken, body });
    const asModerator = await req(method, pathname, { token: modToken, body });
    if (asWriter.status !== 403 || asModerator.status !== 403) {
      memberMutationFailures.push(`${label}: writer=${asWriter.status} moderator=${asModerator.status}`);
    }
  }
  check('content writers and moderators cannot create, edit, disable, reset or delete user accounts', memberMutationFailures.length === 0, memberMutationFailures.join('; '));
  const targetAfter = await req('GET', '/api/studio/users', { token: ownerToken });
  const targetRow = targetAfter.data?.items?.find((u) => u.id === targetId);
  check('member account data is unchanged after refused attempts', targetRow?.role === 'writer' && targetRow?.active === true, JSON.stringify(targetRow));

  const badRolePatch = await req('PATCH', `/api/studio/users/${targetId}`, { token: ownerToken, body: { role: 'owner' } });
  const badRoleAdmin = await req('POST', '/api/studio/users', { token: ownerToken, body: { username: 'badrole1', password: 'Str0ngPass!234', role: 'admin' } });
  check('only content writer and moderator roles can be assigned', badRolePatch.status === 400 && badRoleAdmin.status === 400, JSON.stringify([badRolePatch.status, badRoleAdmin.status]));

  // ---------- private / local image URLs blocked ----------
  const privateCases = [
    { image: 'http://127.0.0.1:5000/x.png' },
    { image: 'http://localhost/x.png' },
    { gallery: [{ url: 'http://169.254.169.254/latest/meta-data' }] },
    { image: 'http://10.0.0.5/x.png' },
    { image: 'http://[::1]/x.png' },
    { content: 'Body text long enough to pass validation. '.repeat(2) + '\n\n![x](http://192.168.1.1/cam.jpg)' },
  ];
  let allRejected = true;
  for (const extra of privateCases) {
    const r = await req('POST', '/api/studio/articles', { token: ownerToken, body: { article: articleBody({ slug: `priv-${crypto.randomBytes(3).toString('hex')}`, ...extra }) } });
    if (r.status !== 400) {
      allRejected = false;
      console.log('  private URL case was not rejected:', JSON.stringify(extra), r.status);
    }
  }
  check('local/private image URLs are rejected for cover, gallery and content', allRejected);

  // ---------- public search pagination cap ----------
  const hugePage = await req('GET', '/api/articles?page=9999999999&limit=24');
  check('public page number is capped', hugePage.status === 200 && hugePage.data.page >= 1 && hugePage.data.page <= 500, JSON.stringify(hugePage.data.page));

  // ---------- session invalidation ----------
  const oldWriterToken = writerToken;
  const changed = await req('POST', '/api/auth/change-password', { token: oldWriterToken, body: { currentPassword: 'Str0ngPass!234', newPassword: 'NewStr0ngPass!456' } });
  check('member password change returns a new session', changed.status === 200 && changed.data?.token && changed.data.token !== oldWriterToken);
  const oldTokenUse = await req('GET', '/api/studio/bootstrap', { token: oldWriterToken });
  check('old token is invalid after password change', oldTokenUse.status === 401);
  const newTokenUse = await req('GET', '/api/studio/bootstrap', { token: changed.data.token });
  check('new token works after password change', newTokenUse.status === 200);

  const modTokenBeforeRole = modToken;
  const demote = await req('PATCH', `/api/studio/users/${modLogin.data.user.id}`, { token: ownerToken, body: { role: 'writer' } });
  check('owner changes member role', demote.status === 200 && demote.data?.role === 'writer');
  const oldRoleToken = await req('GET', '/api/studio/bootstrap', { token: modTokenBeforeRole });
  check('role change invalidates existing member token', oldRoleToken.status === 401);
  const reset = await req('POST', `/api/studio/users/${writerCreate.data.id}/reset-password`, { token: ownerToken, body: { newPassword: 'ResetStr0ngPass!789' } });
  const afterReset = await req('GET', '/api/studio/bootstrap', { token: changed.data.token });
  check('password reset invalidates existing member token', reset.status === 200 && afterReset.status === 401);

  const logout = await req('POST', '/api/auth/logout', { token: writer2 });
  const afterLogout = await req('GET', '/api/studio/bootstrap', { token: writer2 });
  check('member logout revokes token', logout.status === 200 && afterLogout.status === 401);

  // brute-force limiter is per IP+username and never locks the account in the database
  const writer2Again = await req('POST', '/api/auth/login', { body: { username: 'writer2', password: 'Str0ngPass!234' } });
  check('other accounts on same IP are unaffected by failed attempts', writer2Again.status === 200);
  let got429 = false;
  for (let i = 0; i < 12; i += 1) {
    const r = await req('POST', '/api/auth/login', { body: { username: 'writer2', password: `WrongPass${i}9` } });
    if (r.status === 429) got429 = true;
  }
  check('repeated failures for one username are throttled (429)', got429);
  // Verify database has no lockout fields and no owner role
  await mongoose.connect(`${MONGO_BASE}/${DB1}`);
  const db = mongoose.connection.db;
  const memberDocs = await db.collection('users').find({}).toArray();
  check('website DB users collection stores no owner role', memberDocs.every((u) => u.role === 'moderator' || u.role === 'writer'), JSON.stringify(memberDocs.map((u) => u.role)));
  check('website DB users collection has no lockout fields', memberDocs.every((u) => u.lockedUntil === undefined && u.failedAttempts === undefined));
  const ownerDocs = await db.collection('users').find({ $or: [{ role: 'owner' }, { username: /^owner/i }] }).toArray();
  check('owner account is not stored in the website database', ownerDocs.length === 0);

  // A manually inserted owner-role row must stay inert and untouchable.
  const shadowOwnerId = new mongoose.Types.ObjectId();
  await db.collection('users').insertOne({
    _id: shadowOwnerId,
    username: 'shadowowner',
    usernameLower: 'shadowowner',
    role: 'owner',
    active: true,
    password: await hashPassword('ShadowOwner!234'),
    sessionVersion: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const shadowLogin = await req('POST', '/api/auth/login', { body: { username: 'shadowowner', password: 'ShadowOwner!234' } });
  check('a database row with the owner role cannot sign in as a team member', shadowLogin.status === 403, JSON.stringify(shadowLogin.data));
  const listWithShadow = await req('GET', '/api/studio/users', { token: ownerToken });
  check(
    'user list never exposes an owner-role row as an editable member',
    listWithShadow.status === 200 && !listWithShadow.data.items.some((u) => u.id === String(shadowOwnerId)) && listWithShadow.data.items.every((u) => u.role === 'moderator' || u.role === 'writer')
  );
  const shadowEdits = [];
  for (const [method, pathname, body] of [
    ['PATCH', `/api/studio/users/${shadowOwnerId}`, { role: 'writer' }],
    ['PATCH', `/api/studio/users/${shadowOwnerId}`, { active: false }],
    ['POST', `/api/studio/users/${shadowOwnerId}/reset-password`, { newPassword: 'ShadowReset!234' }],
    ['DELETE', `/api/studio/users/${shadowOwnerId}`, undefined],
  ]) {
    shadowEdits.push(await req(method, pathname, { token: ownerToken, body }));
  }
  check('owner-role database row cannot be edited, disabled, reset or deleted', shadowEdits.every((r) => r.status === 403), JSON.stringify(shadowEdits.map((r) => r.status)));
  const shadowAfter = await db.collection('users').findOne({ _id: shadowOwnerId });
  check('owner-role database row is unchanged after refused edits', Boolean(shadowAfter) && shadowAfter.role === 'owner' && shadowAfter.active === true);
  await db.collection('users').deleteOne({ _id: shadowOwnerId });

  // ---------- owner database management ----------
  const dbTest = await req('POST', '/api/studio/database/test', { token: ownerToken, body: { uri: MONGO_BASE, database: DB2 } });
  check('owner can test another database target', dbTest.status === 200 && dbTest.data?.database === DB2, JSON.stringify(dbTest.data));
  const dbTestBad = await req('POST', '/api/studio/database/test', { token: ownerToken, body: { uri: 'mongodb://127.0.0.1:27017\nEVIL=1', database: 'x' } });
  check('database URI with line break is rejected', dbTestBad.status === 400);
  const dbBadName = await req('POST', '/api/studio/database/test', { token: ownerToken, body: { uri: MONGO_BASE, database: 'system.bad' } });
  check('invalid database name is rejected', dbBadName.status === 400);
  const overview = await req('GET', '/api/studio/database/overview', { token: ownerToken });
  check('owner can read database overview', overview.status === 200 && overview.data?.currentDatabase === DB1 && Array.isArray(overview.data.databases));
  const switchRes = await req('PUT', '/api/studio/database', { token: ownerToken, body: { uri: MONGO_BASE, database: DB2 } });
  check('owner switches live database', switchRes.status === 200 && switchRes.data?.status?.database === DB2 && switchRes.data?.server?.database === DB2, JSON.stringify(switchRes.data?.server));
  const envText2 = fs.readFileSync(path.join(stateDir, '.env'), 'utf8');
  check('switch rewrites MONGODB_URI only', envText2.includes(`MONGODB_URI=${MONGO_BASE}/${DB2}`) && envText2.includes('OWNER_PUBLIC_KEY=') && envText2.includes('OWNER_NAME=owner1'));
  check('switch keeps owner token valid (owner is not in the database)', (await req('GET', '/api/studio/bootstrap', { token: ownerToken })).status === 200);
  const switchBack = await req('PUT', '/api/studio/database', { token: ownerToken, body: { uri: MONGO_BASE, database: DB1 } });
  check('owner switches back to original database', switchBack.status === 200 && switchBack.data?.status?.database === DB1);
  const badScheme = await req('PUT', '/api/studio/database', { token: ownerToken, body: { uri: 'http://127.0.0.1:27017', database: DB1 } });
  check('non-mongodb URI is rejected', badScheme.status === 400);

  // ---------- owner key rotation + logout ----------
  const newKey = newOwnerKey();
  const rotate = await req('POST', '/api/owner/rotate', { token: ownerToken, body: { publicKey: newKey.publicKey } });
  check('owner key rotation succeeds', rotate.status === 200 && rotate.data?.kid, JSON.stringify(rotate.data));
  const oldOwnerToken = await req('GET', '/api/studio/bootstrap', { token: ownerToken });
  const oldToken2 = await req('GET', '/api/studio/bootstrap', { token: ownerToken2 });
  check('rotation invalidates all previous owner tokens', oldOwnerToken.status === 401 && oldToken2.status === 401);
  const oldKeyLogin = await ownerLogin(ownerKey);
  check('old owner key can no longer sign in', oldKeyLogin.status === 401);
  const newKeyLogin = await ownerLogin(newKey);
  check('rotated owner key signs in', newKeyLogin.status === 200 && newKeyLogin.data?.user?.role === 'owner');
  const newOwnerToken = newKeyLogin.data.token;
  const rotatedSignout = await req('POST', '/api/owner/logout', { token: newOwnerToken });
  const afterOwnerLogout = await req('GET', '/api/studio/bootstrap', { token: newOwnerToken });
  check('owner logout revokes token', rotatedSignout.status === 200 && afterOwnerLogout.status === 401);

  // ---------- misc hardening ----------
  const wideBody = await req('POST', '/api/owner/enroll', { body: { token: 'x'.repeat(300 * 1024) } });
  check('oversized JSON body is rejected', wideBody.status === 413, String(wideBody.status));
  const health = await req('GET', '/api/health');
  check('health works', health.status === 200 && health.data.status === 'ok');
} finally {
  try {
    child.kill();
  } catch {
    // already stopped
  }
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  for (const name of [DB1, DB2]) {
    try {
      const c = await mongoose.createConnection(`${MONGO_BASE}/${name}`, { serverSelectionTimeoutMS: 2000 }).asPromise();
      await c.dropDatabase();
      await c.close();
    } catch {
      // ignore cleanup errors
    }
  }
  try {
    fs.rmSync(stateDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('Server log:\n' + serverLog.slice(-3000));
  process.exit(1);
}
