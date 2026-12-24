import { app, BrowserWindow, ipcMain, Menu, shell, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { startLocalMongo, LOCAL_PORT, DB_PATH } from '../server/src/localMongo.js';
import { config as serverConfig } from '../server/src/config.js';
import { CATEGORIES } from '../server/src/data/articles.js';
import { createAuth } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENV_PATH = path.resolve(__dirname, '..', 'server', '.env');
const DEFAULT_DB_NAME = serverConfig.localDbName;
const SITE_URL = serverConfig.siteUrl;
const DEFAULT_SERVER_URI = `mongodb://127.0.0.1:${LOCAL_PORT}`;
const ARTICLE_COLUMNS = 'articles';
const MAX_GALLERY = 12;
const SESSION_IDLE_MS = 16 * 60 * 1000;
const SETTINGS_ENC_PREFIX = 'enc:v1:';
const RENDERER_URL = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;

let client = null;
let db = null;
let mongoVersion = null;
let lastDbError = '';
let config = { serverUri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME, syncServerEnv: true };
let configSource = 'default';
let mainWindow = null;
let auth = null;
const session = { authed: false, lastActivity: 0 };

// ---------- config helpers ----------

const displayHost = (uri) =>
  String(uri)
    .replace(/^mongodb(\+srv)?:\/\//, '')
    .replace(/^[^@/]*@/, '')
    .split(/[/?]/)[0];

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const authFile = () => path.join(app.getPath('userData'), 'auth.json');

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

const isDefaultLocal = (serverUri) =>
  new RegExp(`^mongodb://(127\\.0\\.0\\.1|localhost):${LOCAL_PORT}(?:[/?].*)?$`, 'i').test(serverUri);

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
    syncServerEnv: config.syncServerEnv !== false,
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

async function connectTo(target, { autostart = true } = {}) {
  let newClient;
  try {
    newClient = await openClient(target.serverUri);
  } catch (err) {
    if (autostart && isDefaultLocal(target.serverUri) && serverConfig.mongoAutostart) {
      console.log(`[admin] could not reach ${displayHost(target.serverUri)}; starting local MongoDB on 127.0.0.1:${LOCAL_PORT} (dbpath: ${DB_PATH})...`);
      try {
        await startLocalMongo();
        newClient = await openClient(target.serverUri);
      } catch (startErr) {
        throw new Error(`Could not start local MongoDB: ${startErr.message}`);
      }
    } else {
      throw err;
    }
  }

  const newDb = newClient.db(target.database);
  const info = await newDb.admin().serverInfo().catch(() => null);
  if (client) await client.close().catch(() => {});
  client = newClient;
  db = newDb;
  mongoVersion = info?.version || null;
  lastDbError = '';
  console.log(`[admin] connected to MongoDB ${mongoVersion || ''} at ${displayHost(target.serverUri)} / ${target.database}`);
}

async function connectDB() {
  try {
    await connectTo(config);
  } catch (err) {
    lastDbError = `Could not reach ${displayHost(config.serverUri)} (${err.code || err.message})`;
    console.error('[admin] database unavailable:', lastDbError);
  }
}

function requireDb() {
  if (!db) throw new Error('Database is not connected. Open Database settings to fix the connection.');
  return db;
}

// ---------- helpers ----------

const wrap = async (fn) => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    console.error('[admin]', err.message);
    return { ok: false, error: err.message || 'Unexpected error' };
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
  };
}

function toGallery(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item.url === 'string')
    .map((item) => ({ url: item.url, caption: typeof item.caption === 'string' ? item.caption : '' }));
}

function toFullArticle(doc) {
  return {
    ...toListItem(doc),
    content: doc.content || '',
    gallery: toGallery(doc.gallery),
    createdAt: iso(doc.createdAt),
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

async function status() {
  const base = {
    uri: displayHost(config.serverUri),
    serverUri: config.serverUri,
    database: config.database,
    port: LOCAL_PORT,
    version: mongoVersion,
    dbPath: DB_PATH,
  };
  try {
    const conn = requireDb();
    await conn.command({ ping: 1 });
    const col = conn.collection(ARTICLE_COLUMNS);
    const [articles, categories, featured] = await Promise.all([
      col.countDocuments(),
      col.distinct('category'),
      col.countDocuments({ featured: true }),
    ]);
    return { connected: true, ...base, articles, categories: categories.filter(Boolean).length, featured };
  } catch (err) {
    return { connected: false, ...base, error: lastDbError || err.message };
  }
}

async function bootstrap() {
  const st = await status();
  const categories = st.connected ? await listCategories() : CATEGORIES.map((name) => ({ name, count: 0 }));
  return { status: st, categories, settings: settingsPayload() };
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

function guard(fn) {
  return async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized request.' };
    if (!session.authed) {
      return { ok: false, error: 'Authentication required. Sign in to continue.', code: 'AUTH_REQUIRED' };
    }
    if (Date.now() - session.lastActivity > SESSION_IDLE_MS) {
      session.authed = false;
      return { ok: false, error: 'Session locked after inactivity. Sign in again.', code: 'AUTH_REQUIRED' };
    }
    session.lastActivity = Date.now();
    return wrap(() => fn(...args));
  };
}

function unlock(user) {
  session.authed = true;
  session.lastActivity = Date.now();
  return { user, ...auth.status(), authed: true };
}

function registerIpc() {
  ipcMain.handle('admin:auth:status', authHandler(() => ({ ...auth.status(), authed: session.authed, siteUrl: SITE_URL })));

  ipcMain.handle('admin:auth:setup', authHandler(async (payload) => {
    const user = await auth.setup(payload);
    return unlock(user);
  }));

  ipcMain.handle('admin:auth:login', authHandler(async (payload) => {
    const user = await auth.login(payload);
    return unlock(user);
  }));

  ipcMain.handle('admin:auth:lock', authHandler(() => {
    session.authed = false;
    session.lastActivity = 0;
    return { locked: true };
  }));

  ipcMain.handle('admin:auth:changePassword', guard(async (payload) => {
    const user = await auth.changePassword(payload);
    return { user: { username: user.username } };
  }));

  ipcMain.handle('admin:bootstrap', guard(() => bootstrap()));

  ipcMain.handle('admin:reconnect', guard(async () => {
    await connectDB();
    return bootstrap();
  }));

  ipcMain.handle('admin:settings:get', guard(async () => settingsPayload()));

  ipcMain.handle('admin:settings:test', guard(async (payload) => {
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    let testClient = null;
    try {
      try {
        testClient = await openClient(target.serverUri, 3000);
      } catch (err) {
        if (isDefaultLocal(target.serverUri) && serverConfig.mongoAutostart) {
          await startLocalMongo();
          testClient = await openClient(target.serverUri, 3000);
        } else {
          throw err;
        }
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
  }));

  ipcMain.handle('admin:settings:save', guard(async (payload) => {
    const target = normalizeTarget({ uri: payload?.uri, database: payload?.database });
    const syncServerEnv = payload?.syncServerEnv !== false;
    await connectTo(target);
    config = { ...target, syncServerEnv };
    configSource = 'file';
    saveSettingsFile({ serverUri: config.serverUri, database: config.database, syncServerEnv });
    let envUpdated = false;
    if (syncServerEnv) {
      writeEnvUri(config);
      envUpdated = true;
    }
    const bs = await bootstrap();
    return { ...bs, envUpdated };
  }));

  ipcMain.handle('admin:settings:reset', guard(async () => {
    const target = { serverUri: DEFAULT_SERVER_URI, database: DEFAULT_DB_NAME };
    await connectTo(target);
    const keepSync = config.syncServerEnv !== false;
    config = { ...target, syncServerEnv: keepSync };
    configSource = 'default';
    try {
      fs.rmSync(settingsFile(), { force: true });
    } catch {
      // nothing to remove
    }
    let envUpdated = false;
    if (keepSync) {
      writeEnvUri(config);
      envUpdated = true;
    }
    const bs = await bootstrap();
    return { ...bs, envUpdated };
  }));

  ipcMain.handle('admin:db:overview', guard(async () => {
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

  ipcMain.handle('admin:list', guard(async (params) => {
      const { q = '', category = '', sort = 'latest', page = 1, limit = 8 } = params || {};
      const col = requireDb().collection(ARTICLE_COLUMNS);
      const filter = {};
      if (category) filter.category = String(category);

      const term = String(q).trim();
      if (term) {
        const rx = new RegExp(escapeRegex(term), 'i');
        filter.$or = [{ title: rx }, { summary: rx }, { author: rx }, { tags: rx }, { slug: rx }];
      }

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
        .find(filter, { projection: { content: 0 } })
        .sort(sortMap[sort] || sortMap.latest)
        .skip((current - 1) * perPage)
        .limit(perPage)
        .toArray();

      return { items: docs.map(toListItem), total, page: current, pages, perPage };
  }));

  ipcMain.handle('admin:get', guard(async (id) => {
      const doc = await requireDb().collection(ARTICLE_COLUMNS).findOne({ _id: parseId(id) });
      if (!doc) throw new Error('Article not found.');
      return toFullArticle(doc);
  }));

  ipcMain.handle('admin:save', guard(async (payload) => {
      const col = requireDb().collection(ARTICLE_COLUMNS);
      const id = payload?.id ? parseId(payload.id) : null;
      const v = validateArticle(payload?.article);
      const now = new Date();

      const fields = {
        title: v.title,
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
      };

      if (id) {
        const existing = await col.findOne({ _id: id });
        if (!existing) throw new Error('Article not found.');
        let slug = existing.slug;
        if (v.slugInput) {
          const desired = slugify(v.slugInput);
          if (desired && desired !== existing.slug) slug = await uniqueSlug(col, desired, id);
        }
        fields.slug = slug;
        await col.updateOne({ _id: id }, { $set: fields });
        const updated = await col.findOne({ _id: id });
        return toFullArticle(updated);
      }

      const base = slugify(v.slugInput || v.title) || `article-${now.getTime().toString(36)}`;
      const slug = await uniqueSlug(col, base, null);
      const doc = {
        title: fields.title,
        slug,
        summary: fields.summary,
        content: fields.content,
        category: fields.category,
        author: fields.author,
        image: fields.image,
        gallery: fields.gallery,
        tags: fields.tags,
        views: 0,
        featured: fields.featured,
        publishedAt: fields.publishedAt,
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      const res = await col.insertOne(doc);
      return toFullArticle({ ...doc, _id: res.insertedId });
  }));

  ipcMain.handle('admin:delete', guard(async (id) => {
      const _id = parseId(id);
      const res = await requireDb().collection(ARTICLE_COLUMNS).deleteOne({ _id });
      if (!res.deletedCount) throw new Error('Article not found.');
      return { id };
  }));

  ipcMain.handle('admin:openExternal', guard(async (url) => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened.');
      await shell.openExternal(url);
      return { opened: url };
  }));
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
  auth = createAuth({ filePath: authFile() });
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
