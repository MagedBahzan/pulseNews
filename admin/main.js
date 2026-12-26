import { app, BrowserWindow, ipcMain, Menu, shell, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { config as serverConfig } from '../server/src/config.js';
import { CATEGORIES } from '../server/src/data/articles.js';
import { createUserService } from './users.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENV_PATH = path.resolve(__dirname, '..', 'server', '.env');
const DEFAULT_DB_NAME = serverConfig.defaultDbName;
const SITE_URL = serverConfig.siteUrl;
const DEFAULT_SERVER_URI = serverConfig.mongoDefaultUri;
const SERVER_URL = serverConfig.serverUrl;
const ARTICLE_COLUMNS = 'articles';
const MAX_GALLERY = 12;
const SESSION_IDLE_MS = 16 * 60 * 1000;
const SETTINGS_ENC_PREFIX = 'enc:v1:';
const RENDERER_URL = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
const REVIEW_STATUSES = ['pending', 'rejected'];

let client = null;
let db = null;
let mongoVersion = null;
let lastDbError = '';
let config = { serverUri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME, syncServerEnv: true };
let configSource = 'default';
let serverAuth = { token: '', expiresAt: 0, username: '' };
let lastServerError = '';
let pendingServerSync = false;
let mainWindow = null;
const users = createUserService({ getDb: () => db });
const session = { authed: false, userId: null, username: '', role: '', lastActivity: 0 };

// ---------- config helpers ----------

const displayHost = (uri) =>
  String(uri)
    .replace(/^mongodb(\+srv)?:\/\//, '')
    .replace(/^[^@/]*@/, '')
    .split(/[/?]/)[0];

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function canEncryptSettings() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

// Connection URIs may embed credentials, so they are encrypted with the OS keystore when available.
function saveSettingsFile(data) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  const json = JSON.stringify(data, null, 2);
  const payload = canEncryptSettings()
    ? `${SETTINGS_ENC_PREFIX}${safeStorage.encryptString(json).toString('base64')}`
    : json;
  fs.writeFileSync(settingsFile(), payload, { mode: 0o600 });
}

function readSettingsFile() {
  const raw = fs.readFileSync(settingsFile(), 'utf8').trim();
  if (!raw) return null;
  if (!raw.startsWith(SETTINGS_ENC_PREFIX)) return JSON.parse(raw);
  if (!canEncryptSettings()) throw new Error('Encrypted settings cannot be read on this system.');
  return JSON.parse(safeStorage.decryptString(Buffer.from(raw.slice(SETTINGS_ENC_PREFIX.length), 'base64')));
}

function parseMongoUri(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Connection URI is required.');
  const match = raw.match(/^(mongodb(?:\+srv)?):\/\/([^/?#]+)(?:\/([^?#]*))?(\?[^#]*)?$/i);
  if (!match) throw new Error('Connection URI must look like mongodb://host:port or mongodb+srv://host/database');
  const [, scheme, authority, dbPath = '', query = ''] = match;
  const hostPart = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  if (!hostPart) throw new Error('Connection URI must include a host.');
  if (!/^[A-Za-z0-9.\-:[\],_]+$/.test(hostPart)) throw new Error('Connection URI contains an invalid host.');
  return {
    serverUri: `${scheme}://${authority}${query}`,
    pathDb: decodeURIComponent(dbPath.split('/')[0] || ''),
  };
}

function validateDbName(name) {
  const value = String(name ?? '').trim();
  if (!value) throw new Error('Database name is required.');
  if (value.length > 60) throw new Error('Database name must be 60 characters or fewer.');
  if (/[\/\\. "$*<>:|?\x00]/.test(value) || value.startsWith('system.')) {
    throw new Error('Database name contains characters that are not allowed (/ \\ . " $ * < > : | ? spaces).');
  }
  return value;
}

function normalizeTarget({ uri, database, fallbackDb = DEFAULT_DB_NAME }) {
  const { serverUri, pathDb } = parseMongoUri(uri);
  const dbName = String(database ?? '').trim() || pathDb || fallbackDb;
  return { serverUri, database: validateDbName(dbName) };
}

function fullUriFor(target) {
  const [base, query] = target.serverUri.split('?');
  return `${base}/${target.database}${query ? `?${query}` : ''}`;
}

function defaultConfig() {
  const envUri = serverConfig.mongoUri;
  if (envUri) {
    try {
      const parsed = parseMongoUri(envUri);
      return {
        serverUri: parsed.serverUri,
        database: validateDbName(parsed.pathDb || DEFAULT_DB_NAME),
        syncServerEnv: true,
      };
    } catch (err) {
      console.warn(`[admin] ignoring invalid MONGODB_URI env: ${err.message}`);
    }
  }
  return { serverUri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME, syncServerEnv: true };
}

function initConfig() {
  const defaults = defaultConfig();
  try {
    const saved = readSettingsFile();
    if (saved && typeof saved.serverUri === 'string') {
      const target = normalizeTarget({ uri: saved.serverUri, database: saved.database, fallbackDb: defaults.database });
      config = { ...target, syncServerEnv: saved.syncServerEnv !== false };
      configSource = 'file';
      return;
    }
  } catch {
    // no saved settings yet or unreadable file
  }
  config = defaults;
  configSource = 'default';
}

function readEnvUri() {
  try {
    const env = fs.readFileSync(SERVER_ENV_PATH, 'utf8');
    const match = env.match(/^MONGODB_URI=(.*)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function writeEnvUri(target) {
  const line = `MONGODB_URI=${fullUriFor(target)}`;
  let content = '';
  try {
    content = fs.readFileSync(SERVER_ENV_PATH, 'utf8');
  } catch {
    content = '';
  }
  if (/^MONGODB_URI=.*$/m.test(content)) {
    content = content.replace(/^MONGODB_URI=.*$/m, line);
  } else {
    content = (content ? `${content.replace(/\s*$/, '')}\n` : '') + `${line}\n`;
  }
  fs.mkdirSync(path.dirname(SERVER_ENV_PATH), { recursive: true });
  fs.writeFileSync(SERVER_ENV_PATH, content.endsWith('\n') ? content : `${content}\n`);
}

function settingsPayload() {
  return {
    uri: config.serverUri,
    database: config.database,
    syncServerEnv: true,
    serverUrl: SERVER_URL || '',
    source: configSource,
    defaults: { uri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME },
    envPath: SERVER_ENV_PATH,
    envUri: readEnvUri(),
    settingsFile: settingsFile(),
  };
}

// ---------- database connection ----------

async function openClient(serverUri, timeout = 2500) {
  const c = new MongoClient(serverUri, { serverSelectionTimeoutMS: timeout, appName: 'newswepsite-admin' });
  try {
    await c.connect();
    await c.db('admin').command({ ping: 1 });
    return c;
  } catch (err) {
    await c.close().catch(() => {});
    throw err;
  }
}

async function connectTo(target) {
  let newClient;
  try {
    newClient = await openClient(target.serverUri);
  } catch (err) {
    throw new Error(
      `Could not reach MongoDB at ${displayHost(target.serverUri)}. ` +
        'Make sure your local MongoDB server is running (you can check it in MongoDB Compass), ' +
        `then try again. (${err.code || err.message})`
    );
  }

  const newDb = newClient.db(target.database);
  const info = await newDb.admin().serverInfo().catch(() => null);
  if (client) await client.close().catch(() => {});
  client = newClient;
  db = newDb;
  mongoVersion = info?.version || null;
  lastDbError = '';
  await users.ensureIndexes().catch((err) => console.warn('[admin] could not create user indexes:', err.message));
  console.log(`[admin] connected to MongoDB ${mongoVersion || ''} at ${displayHost(target.serverUri)} / ${target.database}`);
}

async function connectDB() {
  try {
    await connectTo(config);
  } catch (err) {
    lastDbError = err.message || `Could not reach ${displayHost(config.serverUri)}`;
    console.error('[admin] database unavailable:', lastDbError);
  }
}

function requireDb() {
  if (!db) throw new Error('Database is not connected. Open Database settings to fix the connection.');
  return db;
}

// Pre-login connection changes are only allowed while no database is reachable;
// once connected, changing the connection requires an unlocked admin session.
async function requirePreLoginDbChange() {
  if (!db) return;
  try {
    await db.command({ ping: 1 });
  } catch {
    return;
  }
  throw new Error('The database is already connected. Sign in as an administrator to change the connection.');
}

async function testTarget(target) {
  let testClient = null;
  try {
    try {
      testClient = await openClient(target.serverUri, 3000);
    } catch (err) {
      throw new Error(
        `Could not reach MongoDB at ${displayHost(target.serverUri)}. ` +
          'Make sure your local MongoDB server is running (you can check it in MongoDB Compass), ' +
          `then try again. (${err.code || err.message})`
      );
    }
    const testDb = testClient.db(target.database);
    const [info, articles, collections, dbList] = await Promise.all([
      testDb.admin().serverInfo().catch(() => null),
      testDb.collection(ARTICLE_COLUMNS).countDocuments().catch(() => 0),
      testDb.listCollections({}, { nameOnly: true }).toArray().catch(() => []),
      testClient
        .db('admin')
        .admin()
        .listDatabases()
        .then((r) => r.databases.filter((d) => !['admin', 'local', 'config'].includes(d.name)).length)
        .catch(() => 0),
    ]);
    return {
      serverUri: target.serverUri,
      database: target.database,
      version: info?.version || null,
      articles,
      collections: collections.length,
      databases: dbList,
      isCurrent: target.serverUri === config.serverUri && target.database === config.database,
    };
  } finally {
    if (testClient) await testClient.close().catch(() => {});
  }
}

// ---------- website server admin API ----------

function httpError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

async function serverRequest(pathname, { method = 'GET', body, token = '', timeout = 5000 } = {}) {
  if (!SERVER_URL) throw httpError('Website server URL is not configured (SERVER_URL).', 'SERVER_NOT_CONFIGURED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let res;
  try {
    res = await fetch(`${SERVER_URL}${pathname}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw httpError(`The website server at ${SERVER_URL} did not respond in time. Make sure the API server is running, then try again.`, 'SERVER_UNREACHABLE');
    }
    throw httpError(
      `Could not reach the website server at ${SERVER_URL}. Make sure the API server is running (cd server && npm start), then try again.`,
      'SERVER_UNREACHABLE'
    );
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    throw httpError(data?.message || data?.error || `Website server request failed (HTTP ${res.status}).`, 'SERVER_HTTP_ERROR', { status: res.status });
  }
  return data;
}

function getServerToken() {
  if (serverAuth.token && Date.now() < serverAuth.expiresAt - 10_000) return serverAuth.token;
  return '';
}

async function authenticateServerAdmin(username, password) {
  serverAuth = { token: '', expiresAt: 0, username: '' };
  try {
    const data = await serverRequest('/api/admin/session', { method: 'POST', body: { username, password }, timeout: 4000 });
    serverAuth = { token: data.token, expiresAt: Date.parse(data.expiresAt) || 0, username: data.admin?.username || username };
    lastServerError = '';
    return true;
  } catch (err) {
    lastServerError = err.message || 'Could not verify administrator on the website server.';
    return false;
  }
}

async function serverStatusPayload() {
  const payload = {
    configured: Boolean(SERVER_URL),
    url: SERVER_URL || '',
    reachable: false,
    authenticated: false,
    serverDatabase: '',
    serverUri: '',
    adminUser: '',
    pendingSync: pendingServerSync,
    desktopDatabase: config.database,
    error: '',
  };
  if (!SERVER_URL) {
    payload.error = 'SERVER_URL is not configured.';
    return payload;
  }
  const token = getServerToken();
  if (token) {
    try {
      const data = await serverRequest('/api/admin/status', { token, timeout: 4000 });
      payload.reachable = true;
      payload.authenticated = true;
      payload.serverDatabase = data.database || '';
      payload.serverUri = data.uri || '';
      payload.adminUser = data.admin?.username || serverAuth.username;
      if (pendingServerSync) payload.error = lastServerError || 'The website server has not been updated to this database yet.';
      return payload;
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        serverAuth = { token: '', expiresAt: 0, username: '' };
        lastServerError = 'Administrator verification on the website server is required.';
      } else {
        payload.error = err.message;
        return payload;
      }
    }
  }
  try {
    const health = await serverRequest('/api/health', { timeout: 3000 });
    payload.reachable = health?.status === 'ok';
    if (!payload.reachable) payload.error = 'Website server reported an unhealthy state.';
  } catch (err) {
    payload.error = err.message;
  }
  return payload;
}

async function pushServerDatabase(target) {
  const token = getServerToken();
  if (!token) {
    throw httpError('Administrator authorization on the website server is required. Verify your administrator password, then try again.', 'SERVER_AUTH_REQUIRED');
  }
  try {
    const data = await serverRequest('/api/admin/database', {
      method: 'PUT',
      token,
      body: { uri: target.serverUri, database: target.database },
      timeout: 12000,
    });
    pendingServerSync = false;
    return data;
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      serverAuth = { token: '', expiresAt: 0, username: '' };
      throw httpError('Administrator authorization on the website server has expired. Verify your administrator password, then try again.', 'SERVER_AUTH_REQUIRED');
    }
    throw err;
  }
}

async function syncServerAfterAdminAuth(username, password) {
  if (!(await authenticateServerAdmin(username, password))) return;
  if (!pendingServerSync) return;
  try {
    await pushServerDatabase(config);
  } catch (err) {
    lastServerError = err.message;
    console.warn('[admin] pending website server update failed:', err.message);
  }
}

// ---------- helpers ----------

const wrap = async (fn) => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    console.error('[admin]', err.message);
    return { ok: false, error: err.message || 'Unexpected error', ...(err.code ? { code: err.code } : {}) };
  }
};

function parseId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new Error('Invalid article id.');
  return new ObjectId(id);
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);

const articleStatus = (doc) => (REVIEW_STATUSES.includes(doc.status) ? doc.status : 'published');

function toListItem(doc) {
  return {
    id: String(doc._id),
    title: doc.title,
    slug: doc.slug,
    summary: doc.summary,
    category: doc.category,
    author: doc.author,
    image: doc.image || '',
    tags: doc.tags || [],
    views: doc.views || 0,
    featured: Boolean(doc.featured),
    publishedAt: iso(doc.publishedAt),
    updatedAt: iso(doc.updatedAt),
    status: articleStatus(doc),
    submittedBy: doc.submittedByName || null,
    submittedAt: iso(doc.submittedAt),
    reviewedBy: doc.reviewedBy || null,
    reviewedAt: iso(doc.reviewedAt),
    rejectionReason: doc.rejectionReason || '',
    createdBy: doc.createdBy || null,
    createdByName: doc.createdByName || null,
    pendingRevision: doc.pendingRevision
      ? {
          submittedBy: doc.pendingRevision.submittedByName || null,
          submittedAt: iso(doc.pendingRevision.submittedAt),
        }
      : null,
  };
}

function toGallery(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item.url === 'string')
    .map((item) => ({ url: item.url, caption: typeof item.caption === 'string' ? item.caption : '' }));
}

function toRevision(doc) {
  const rev = doc.pendingRevision;
  if (!rev) return null;
  return {
    title: rev.title,
    slug: rev.slug,
    summary: rev.summary,
    content: rev.content || '',
    category: rev.category,
    author: rev.author,
    image: rev.image || '',
    gallery: toGallery(rev.gallery),
    tags: rev.tags || [],
    submittedBy: rev.submittedByName || null,
    submittedAt: iso(rev.submittedAt),
  };
}

function toFullArticle(doc) {
  return {
    ...toListItem(doc),
    content: doc.content || '',
    gallery: toGallery(doc.gallery),
    createdAt: iso(doc.createdAt),
    pendingRevision: toRevision(doc),
  };
}

function validateArticle(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

  const title = str(raw.title).replace(/\s+/g, ' ').trim();
  const summary = str(raw.summary).replace(/\s+/g, ' ').trim();
  const content = str(raw.content).replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  const category = str(raw.category).trim();
  const author = str(raw.author).replace(/\s+/g, ' ').trim();
  const image = str(raw.image).trim();
  const slugInput = str(raw.slug).trim().slice(0, 160);
  const tags = (Array.isArray(raw.tags) ? raw.tags : [])
    .map((t) => str(t).trim().replace(/^#+/, ''))
    .filter(Boolean);

  const gallery = [];
  for (const item of (Array.isArray(raw.gallery) ? raw.gallery : []).slice(0, MAX_GALLERY)) {
    const url = str(item?.url).trim();
    if (!url) continue;
    if (!/^https?:\/\/[^\s]+$/i.test(url)) {
      errors.push('Every gallery image needs a valid image URL starting with http:// or https://.');
      continue;
    }
    gallery.push({ url, caption: str(item?.caption).replace(/\s+/g, ' ').trim().slice(0, 160) });
  }

  if (!title) errors.push('Title is required.');
  else if (title.length > 160) errors.push('Title must be 160 characters or fewer.');
  if (!category) errors.push('Please choose a category.');
  else if (category.length > 40) errors.push('Category must be 40 characters or fewer.');
  if (!author) errors.push('Author is required.');
  else if (author.length > 80) errors.push('Author must be 80 characters or fewer.');
  if (!summary) errors.push('Summary is required.');
  else if (summary.length > 400) errors.push('Summary must be 400 characters or fewer.');
  if (content.length < 40) errors.push('Content must be at least 40 characters.');
  else if (content.length > 60000) errors.push('Content is too long (60,000 characters max).');
  if (image && !/^https?:\/\/[^\s]+$/i.test(image)) errors.push('Image URL must start with http:// or https://.');

  const publishedAt = raw.publishedAt ? new Date(raw.publishedAt) : new Date();
  if (Number.isNaN(publishedAt.getTime())) errors.push('Published date is invalid.');

  if (errors.length) throw new Error(errors.join(' '));

  return {
    title,
    summary,
    content,
    category,
    author,
    image,
    gallery,
    tags: [...new Set(tags.map((t) => t.toLowerCase()))].slice(0, 12),
    featured: Boolean(raw.featured),
    publishedAt,
    slugInput,
  };
}

async function uniqueSlug(col, base, excludeId) {
  let slug = base;
  let n = 2;
  for (;;) {
    const query = { slug };
    if (excludeId) query._id = { $ne: excludeId };
    const existing = await col.findOne(query, { projection: { _id: 1 } });
    if (!existing) return slug;
    slug = `${base}-${n++}`;
  }
}

async function listCategories() {
  const docs = await requireDb()
    .collection(ARTICLE_COLUMNS)
    .aggregate([
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ])
    .toArray();
  const counts = new Map(docs.map((d) => [d._id, d.count]));
  const ordered = [...CATEGORIES];
  for (const d of docs) if (d._id && !ordered.includes(d._id)) ordered.push(d._id);
  return ordered.map((name) => ({ name, count: counts.get(name) || 0 }));
}

function reviewFilter(scope = {}) {
  return { ...scope, $or: [{ status: 'pending' }, { pendingRevision: { $ne: null } }] };
}

async function status(ctx = {}) {
  const base = {
    uri: displayHost(config.serverUri),
    serverUri: config.serverUri,
    database: config.database,
    version: mongoVersion,
  };
  try {
    const conn = requireDb();
    await conn.command({ ping: 1 });
    const col = conn.collection(ARTICLE_COLUMNS);
    const scope = ctx.role === 'admin' ? {} : { createdBy: ctx.id };
    const [articles, categories, featured, pending] = await Promise.all([
      col.countDocuments(scope),
      col.distinct('category', scope),
      col.countDocuments({ ...scope, featured: true }),
      col.countDocuments(reviewFilter(scope)),
    ]);
    return { connected: true, ...base, articles, categories: categories.filter(Boolean).length, featured, pending };
  } catch (err) {
    return { connected: false, ...base, error: lastDbError || err.message };
  }
}

async function bootstrap(ctx) {
  const st = await status(ctx);
  const categories = st.connected ? await listCategories() : CATEGORIES.map((name) => ({ name, count: 0 }));
  const payload = { status: st, categories, user: ctx };
  if (ctx.role === 'admin') payload.settings = settingsPayload();
  return payload;
}

// ---------- IPC ----------

function isTrustedSender(event) {
  try {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    const url = event.senderFrame?.url;
    if (typeof url !== 'string') return false;
    return url.split(/[?#]/)[0] === RENDERER_URL;
  } catch {
    return false;
  }
}

// Auth endpoints only require a trusted renderer; everything else also requires an unlocked session.
function authHandler(fn) {
  return async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized request.' };
    return wrap(() => fn(...args));
  };
}

function authRequired(error = 'Authentication required. Sign in to continue.') {
  return { ok: false, error, code: 'AUTH_REQUIRED' };
}

function clearSession() {
  session.authed = false;
  session.userId = null;
  session.username = '';
  session.role = '';
  session.lastActivity = 0;
  serverAuth = { token: '', expiresAt: 0, username: '' };
}

// Re-checks the signed-in user against the database on every call so role changes,
// deactivation and deletion take effect immediately. Passes { id, username, role } to fn.
function guard(fn, { role } = {}) {
  return async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized request.' };
    if (!session.authed) return authRequired();
    if (Date.now() - session.lastActivity > SESSION_IDLE_MS) {
      clearSession();
      return authRequired('Session locked after inactivity. Sign in again.');
    }
    let doc;
    try {
      doc = await users.findById(session.userId);
    } catch (err) {
      return { ok: false, error: err.message || 'Database is not connected.' };
    }
    if (!doc || doc.active === false) {
      clearSession();
      return authRequired('Your session is no longer valid. Sign in again.');
    }
    session.username = doc.username;
    session.role = doc.role === 'admin' ? 'admin' : 'user';
    if (role === 'admin' && session.role !== 'admin') {
      return { ok: false, error: 'Administrator permission is required for this action.', code: 'FORBIDDEN' };
    }
    session.lastActivity = Date.now();
    return wrap(() => fn({ id: String(doc._id), username: doc.username, role: session.role }, ...args));
  };
}

const adminOnly = (fn) => guard(fn, { role: 'admin' });

function unlock(user) {
  session.authed = true;
  session.userId = user.id;
  session.username = user.username;
  session.role = user.role === 'admin' ? 'admin' : 'user';
  session.lastActivity = Date.now();
  return { user, authed: true };
}

function sessionUser() {
  return { id: session.userId, username: session.username, role: session.role };
}

async function authStatusPayload() {
  const payload = { authed: false, user: null, siteUrl: SITE_URL, needsSetup: false, dbConnected: false, dbError: '' };
  try {
    requireDb();
    await db.command({ ping: 1 });
    payload.dbConnected = true;
    payload.needsSetup = (await users.countUsers()) === 0;
  } catch (err) {
    payload.dbError = lastDbError || err.message || 'Database is unavailable.';
    payload.connection = { uri: config.serverUri, database: config.database };
  }
  if (session.authed && payload.dbConnected) {
    payload.authed = true;
    payload.user = sessionUser();
  } else if (session.authed) {
    clearSession();
  }
  return payload;
}

function assertCanAccessArticle(ctx, doc) {
  if (ctx.role !== 'admin' && doc.createdBy !== ctx.id) {
    throw new Error('You do not have permission to access this article.');
  }
}

function cleanReviewReason(reason) {
  return typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

function registerIpc() {
  ipcMain.handle('admin:auth:status', authHandler(() => authStatusPayload()));

  ipcMain.handle('admin:auth:reconnect', authHandler(async () => {
    await connectDB();
    return authStatusPayload();
  }));

  ipcMain.handle('admin:auth:setup', authHandler(async (payload) => {
    if (!db) throw new Error(lastDbError || 'Database is not connected. Make sure your local MongoDB server is running, then retry.');
    const user = await users.setup(payload);
    const result = unlock(user);
    await syncServerAfterAdminAuth(payload.username, payload.password);
    return result;
  }));

  ipcMain.handle('admin:auth:login', authHandler(async (payload) => {
    if (!db) throw new Error(lastDbError || 'Database is not connected. Make sure your local MongoDB server is running, then retry.');
    const user = await users.login(payload);
    const result = unlock(user);
    await syncServerAfterAdminAuth(payload.username, payload.password);
    return result;
  }));

  ipcMain.handle('admin:auth:lock', authHandler(() => {
    clearSession();
    return { locked: true };
  }));

  ipcMain.handle('admin:auth:changePassword', guard(async (ctx, payload) => {
    const user = await users.changePassword(ctx.id, payload);
    return { user: { id: user.id, username: user.username, role: user.role } };
  }));

  ipcMain.handle('admin:bootstrap', guard((ctx) => bootstrap(ctx)));

  ipcMain.handle('admin:reconnect', adminOnly(async (ctx) => {
    await connectDB();
    return bootstrap(ctx);
  }));

  ipcMain.handle('admin:settings:get', adminOnly(async () => settingsPayload()));

  ipcMain.handle('admin:auth:testConnection', authHandler(async (payload) => {
    await requirePreLoginDbChange();
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    return testTarget(target);
  }));

  ipcMain.handle('admin:auth:connect', authHandler(async (payload) => {
    await requirePreLoginDbChange();
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    const syncServerEnv = payload?.syncServerEnv !== false;
    try {
      await connectTo(target);
    } catch (err) {
      lastDbError = err.message;
      throw err;
    }
    config = { ...target, syncServerEnv };
    configSource = 'file';
    saveSettingsFile({ serverUri: config.serverUri, database: config.database, syncServerEnv });
    let envUpdated = false;
    if (syncServerEnv) {
      writeEnvUri(config);
      envUpdated = true;
      // No admin is signed in yet; the server is updated automatically after the first admin login.
      pendingServerSync = true;
    }
    clearSession();
    return { ...(await authStatusPayload()), envUpdated };
  }));

  ipcMain.handle('admin:settings:test', adminOnly(async (ctx, payload) => {
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    return testTarget(target);
  }));

  ipcMain.handle('admin:server:status', adminOnly(async () => serverStatusPayload()));

  ipcMain.handle('admin:server:verify', adminOnly(async (ctx, payload) => {
    const password = typeof payload?.password === 'string' ? payload.password : '';
    if (!password) throw new Error('Enter your administrator password.');
    const ok = await authenticateServerAdmin(ctx.username, password);
    if (!ok) throw new Error(lastServerError || 'Could not verify administrator on the website server.');
    if (pendingServerSync) {
      try {
        await pushServerDatabase(config);
      } catch (err) {
        lastServerError = err.message;
      }
    }
    return serverStatusPayload();
  }));

  ipcMain.handle('admin:settings:save', adminOnly(async (ctx, payload) => {
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    const switched = target.serverUri !== config.serverUri || target.database !== config.database;
    let probe;
    try {
      probe = await openClient(target.serverUri);
    } catch (err) {
      throw new Error(
        `Could not reach MongoDB at ${displayHost(target.serverUri)}. ` +
          'Make sure your local MongoDB server is running (you can check it in MongoDB Compass), ' +
          `then try again. (${err.code || err.message})`
      );
    }
    await probe.close().catch(() => {});
    // The running website server must switch first so the site keeps working with the new database.
    const serverResult = await pushServerDatabase(target);
    try {
      await connectTo(target);
    } catch (err) {
      lastDbError = err.message;
      throw err;
    }
    config = { ...target, syncServerEnv: true };
    configSource = 'file';
    saveSettingsFile({ serverUri: config.serverUri, database: config.database });
    pendingServerSync = false;
    const summary = {
      database: serverResult.database || config.database,
      uri: serverResult.uri || fullUriFor(config),
      articles: serverResult.articles ?? 0,
      envUpdated: serverResult.envUpdated !== false,
      warning: serverResult.warning || '',
    };
    if (switched) {
      // Accounts live in the database, so a different database needs a fresh sign-in.
      clearSession();
      return { reloginRequired: true, database: config.database, serverUpdated: true, server: summary };
    }
    const bs = await bootstrap(ctx);
    return { ...bs, serverUpdated: true, server: summary };
  }));

  ipcMain.handle('admin:settings:reset', adminOnly(async (ctx) => {
    const target = { serverUri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME };
    const switched = target.serverUri !== config.serverUri || target.database !== config.database;
    const serverResult = await pushServerDatabase(target);
    await connectTo(target);
    config = { ...target, syncServerEnv: true };
    configSource = 'default';
    try {
      fs.rmSync(settingsFile(), { force: true });
    } catch {
      // nothing to remove
    }
    pendingServerSync = false;
    const summary = {
      database: serverResult.database || config.database,
      uri: serverResult.uri || fullUriFor(config),
      articles: serverResult.articles ?? 0,
      envUpdated: serverResult.envUpdated !== false,
      warning: serverResult.warning || '',
    };
    if (switched) {
      clearSession();
      return { reloginRequired: true, database: config.database, serverUpdated: true, server: summary };
    }
    const bs = await bootstrap(ctx);
    return { ...bs, serverUpdated: true, server: summary };
  }));

  ipcMain.handle('admin:db:overview', adminOnly(async () => {
    const conn = requireDb();
    const [stats, dbList, categories, featured, colls] = await Promise.all([
      conn.command({ dbStats: 1 }).catch(() => null),
      client
        .db('admin')
        .admin()
        .listDatabases()
        .then((r) =>
          r.databases
            .filter((d) => !['admin', 'local', 'config'].includes(d.name))
            .map((d) => ({ name: d.name, sizeOnDisk: d.sizeOnDisk || 0, empty: Boolean(d.empty) }))
            .sort((a, b) => b.sizeOnDisk - a.sizeOnDisk)
        )
        .catch(() => []),
      listCategories(),
      conn.collection(ARTICLE_COLUMNS).countDocuments({ featured: true }),
      conn.listCollections({}, { nameOnly: true }).toArray().catch(() => []),
    ]);
    // listDatabases omits empty databases, so always show the active one.
    if (!dbList.some((d) => d.name === config.database)) {
      dbList.unshift({ name: config.database, sizeOnDisk: 0, empty: true });
    }
    // dbStats.objects stays 0 until WiredTiger's next checkpoint, so count documents directly.
    const documents = (
      await Promise.all(
        colls
          .filter((entry) => entry.type !== 'view')
          .map((entry) => conn.collection(entry.name).estimatedDocumentCount().catch(() => 0))
      )
    ).reduce((sum, n) => sum + n, 0);
    return {
      currentDatabase: config.database,
      serverHost: displayHost(config.serverUri),
      stats: stats
        ? {
            collections: stats.collections || 0,
            objects: documents,
            dataSize: stats.dataSize || 0,
            storageSize: stats.storageSize || 0,
            indexes: stats.indexes || 0,
            indexSize: stats.indexSize || 0,
          }
        : null,
      databases: dbList,
      categories,
      featured,
    };
  }));

  // ---------- articles ----------

  ipcMain.handle('admin:list', guard(async (ctx, params) => {
    const { q = '', category = '', sort = 'latest', page = 1, limit = 8, status: statusFilter = '' } = params || {};
    const col = requireDb().collection(ARTICLE_COLUMNS);
    const clauses = [];
    if (ctx.role !== 'admin') clauses.push({ createdBy: ctx.id });
    if (category) clauses.push({ category: String(category) });

    const st = String(statusFilter || '');
    if (st === 'pending') clauses.push({ status: 'pending' });
    else if (st === 'rejected') clauses.push({ status: 'rejected' });
    else if (st === 'published') clauses.push({ status: { $nin: REVIEW_STATUSES } });
    else if (st === 'needs_review') clauses.push({ $or: [{ status: 'pending' }, { pendingRevision: { $ne: null } }] });

    const term = String(q).trim();
    if (term) {
      const rx = new RegExp(escapeRegex(term), 'i');
      clauses.push({ $or: [{ title: rx }, { summary: rx }, { author: rx }, { tags: rx }, { slug: rx }] });
    }
    const filter = clauses.length ? { $and: clauses } : {};

    const sortMap = {
      latest: { publishedAt: -1 },
      oldest: { publishedAt: 1 },
      updated: { updatedAt: -1 },
      popular: { views: -1 },
      title: { title: 1 },
    };
    const perPage = Math.min(Math.max(Number(limit) || 8, 1), 50);
    const total = await col.countDocuments(filter);
    const pages = Math.max(Math.ceil(total / perPage), 1);
    const current = Math.min(Math.max(Number(page) || 1, 1), pages);
    const docs = await col
      .find(filter, { projection: { content: 0, 'pendingRevision.content': 0, 'pendingRevision.gallery': 0 } })
      .sort(sortMap[sort] || sortMap.latest)
      .skip((current - 1) * perPage)
      .limit(perPage)
      .toArray();

    return { items: docs.map(toListItem), total, page: current, pages, perPage };
  }));

  ipcMain.handle('admin:get', guard(async (ctx, id) => {
    const doc = await requireDb().collection(ARTICLE_COLUMNS).findOne({ _id: parseId(id) });
    if (!doc) throw new Error('Article not found.');
    assertCanAccessArticle(ctx, doc);
    return toFullArticle(doc);
  }));

  ipcMain.handle('admin:save', guard(async (ctx, payload) => {
    const col = requireDb().collection(ARTICLE_COLUMNS);
    const id = payload?.id ? parseId(payload.id) : null;
    const v = validateArticle(payload?.article);
    const now = new Date();
    const isAdmin = ctx.role === 'admin';

    if (id) {
      const existing = await col.findOne({ _id: id });
      if (!existing) throw new Error('Article not found.');
      assertCanAccessArticle(ctx, existing);

      let slug = existing.slug;
      if (v.slugInput) {
        const desired = slugify(v.slugInput);
        if (desired && desired !== existing.slug) slug = await uniqueSlug(col, desired, id);
      }

      if (isAdmin) {
        const fields = {
          title: v.title,
          slug,
          summary: v.summary,
          content: v.content,
          category: v.category,
          author: v.author,
          image: v.image,
          gallery: v.gallery,
          tags: v.tags,
          featured: v.featured,
          publishedAt: v.publishedAt,
          updatedAt: now,
          updatedBy: ctx.id,
          updatedByName: ctx.username,
        };
        if (!REVIEW_STATUSES.includes(existing.status)) fields.rejectionReason = '';
        const update = { $set: fields };
        // An administrator saving directly settles any queued writer revision.
        if (existing.pendingRevision) update.$unset = { pendingRevision: '' };
        await col.updateOne({ _id: id }, update);
        return toFullArticle(await col.findOne({ _id: id }));
      }

      const baseFields = {
        title: v.title,
        slug,
        summary: v.summary,
        content: v.content,
        category: v.category,
        author: v.author,
        image: v.image,
        gallery: v.gallery,
        tags: v.tags,
      };

      if (articleStatus(existing) === 'published') {
        // Keep the live article untouched and queue the edits for administrator approval.
        await col.updateOne(
          { _id: id },
          {
            $set: {
              pendingRevision: {
                ...baseFields,
                submittedBy: ctx.id,
                submittedByName: ctx.username,
                submittedAt: now,
              },
              rejectionReason: '',
              reviewedBy: null,
              reviewedAt: null,
            },
          }
        );
        return toFullArticle(await col.findOne({ _id: id }));
      }

      // Writer's own pending or rejected draft: update it and resubmit for approval.
      await col.updateOne(
        { _id: id },
        {
          $set: {
            ...baseFields,
            status: 'pending',
            submittedBy: ctx.id,
            submittedByName: ctx.username,
            submittedAt: now,
            reviewedBy: null,
            reviewedAt: null,
            rejectionReason: '',
            updatedAt: now,
            updatedBy: ctx.id,
            updatedByName: ctx.username,
          },
        }
      );
      return toFullArticle(await col.findOne({ _id: id }));
    }

    const base = slugify(v.slugInput || v.title) || `article-${now.getTime().toString(36)}`;
    const slug = await uniqueSlug(col, base, null);
    const doc = {
      title: v.title,
      slug,
      summary: v.summary,
      content: v.content,
      category: v.category,
      author: v.author,
      image: v.image,
      gallery: v.gallery,
      tags: v.tags,
      views: 0,
      featured: isAdmin ? v.featured : false,
      publishedAt: isAdmin ? v.publishedAt : now,
      status: isAdmin ? 'published' : 'pending',
      submittedBy: ctx.id,
      submittedByName: ctx.username,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
      createdBy: ctx.id,
      createdByName: ctx.username,
      updatedBy: ctx.id,
      updatedByName: ctx.username,
      __v: 0,
    };
    const res = await col.insertOne(doc);
    return toFullArticle({ ...doc, _id: res.insertedId });
  }));

  ipcMain.handle('admin:approve', adminOnly(async (ctx, id) => {
    const col = requireDb().collection(ARTICLE_COLUMNS);
    const _id = parseId(id);
    const doc = await col.findOne({ _id });
    if (!doc) throw new Error('Article not found.');
    const now = new Date();
    const reviewFields = { reviewedBy: ctx.username, reviewedAt: now, rejectionReason: '', updatedAt: now };

    if (REVIEW_STATUSES.includes(doc.status)) {
      await col.updateOne({ _id }, { $set: { ...reviewFields, status: 'published' } });
    } else if (doc.pendingRevision) {
      const rev = doc.pendingRevision;
      let slug = doc.slug;
      if (rev.slug && rev.slug !== doc.slug) slug = await uniqueSlug(col, rev.slug, _id);
      await col.updateOne(
        { _id },
        {
          $set: {
            title: rev.title,
            slug,
            summary: rev.summary,
            content: rev.content,
            category: rev.category,
            author: rev.author,
            image: rev.image || '',
            gallery: toGallery(rev.gallery),
            tags: rev.tags || [],
            ...reviewFields,
            status: 'published',
            updatedBy: rev.submittedBy || ctx.id,
            updatedByName: rev.submittedByName || ctx.username,
          },
          $unset: { pendingRevision: '' },
        }
      );
    } else {
      throw new Error('This article has no pending changes to approve.');
    }
    return toFullArticle(await col.findOne({ _id }));
  }));

  ipcMain.handle('admin:reject', adminOnly(async (ctx, payload) => {
    const col = requireDb().collection(ARTICLE_COLUMNS);
    const _id = parseId(payload?.id);
    const reason = cleanReviewReason(payload?.reason) || 'Rejected by administrator.';
    const doc = await col.findOne({ _id });
    if (!doc) throw new Error('Article not found.');
    const now = new Date();
    const reviewFields = { reviewedBy: ctx.username, reviewedAt: now, rejectionReason: reason, updatedAt: now };

    if (REVIEW_STATUSES.includes(doc.status)) {
      await col.updateOne({ _id }, { $set: { ...reviewFields, status: 'rejected' } });
    } else if (doc.pendingRevision) {
      await col.updateOne({ _id }, { $set: reviewFields, $unset: { pendingRevision: '' } });
    } else {
      throw new Error('This article has no pending changes to reject.');
    }
    return toFullArticle(await col.findOne({ _id }));
  }));

  ipcMain.handle('admin:delete', adminOnly(async (ctx, id) => {
    const _id = parseId(id);
    const res = await requireDb().collection(ARTICLE_COLUMNS).deleteOne({ _id });
    if (!res.deletedCount) throw new Error('Article not found.');
    return { id };
  }));

  ipcMain.handle('admin:openExternal', guard(async (ctx, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened.');
    await shell.openExternal(url);
    return { opened: url };
  }));

  // ---------- users (administrators only) ----------

  ipcMain.handle('admin:users:list', adminOnly(async () => ({
    items: await users.list(),
    currentId: session.userId,
  })));

  ipcMain.handle('admin:users:create', adminOnly(async (ctx, payload) => users.create(ctx, payload)));

  ipcMain.handle('admin:users:update', adminOnly(async (ctx, payload) => users.update(ctx.id, payload)));

  ipcMain.handle('admin:users:resetPassword', adminOnly(async (ctx, payload) => users.resetPassword(ctx, payload)));

  ipcMain.handle('admin:users:delete', adminOnly(async (ctx, id) => users.remove(ctx.id, id)));
}

// ---------- window / lifecycle ----------

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1040,
    minHeight: 680,
    title: 'NewsPulse Studio',
    backgroundColor: '#f4f3ef',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
    },
  });
  mainWindow = win;

  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.split(/[?#]/)[0] !== RENDERER_URL) event.preventDefault();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  registerIpc();
  initConfig();
  await connectDB();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (client) client.close().catch(() => {});
});
