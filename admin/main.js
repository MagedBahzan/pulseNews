// NewsPulse Studio desktop app: HTTP API client only.
// No database driver, no MongoDB credentials and no copies of server configuration live on this machine.
// The owner (responsible manager) exists only in the local encrypted vault (see ownerVault.js);
// the server stores just the owner's public key and verifies login signatures.
import { app, BrowserWindow, ipcMain, Menu, shell, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  vaultExists,
  readVaultMeta,
  createVault,
  unlockVault,
  changeVaultPassword,
  signOwnerChallenge,
  deleteVault,
} from './ownerVault.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SERVER_URL = 'http://127.0.0.1:5000';
const DEFAULT_SITE_URL = 'http://localhost:5173';
const SESSION_IDLE_MS = 16 * 60 * 1000;
const RENDERER_URL = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
const JSON_LIMIT_TIMEOUT = 8000;

let mainWindow = null;
let config = { serverUrl: DEFAULT_SERVER_URL, siteUrl: DEFAULT_SITE_URL };
const session = { authed: false, token: '', expiresAt: 0, user: null, lastActivity: 0 };

// ---------- local settings (server address only; no credentials are ever stored here) ----------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const vaultDir = () => app.getPath('userData');

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

// The API server must be HTTPS anywhere except on this computer, and must never carry credentials.
function normalizeServerUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error('Server URL is required.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Server URL must be a valid http(s) address, for example https://news.example.com');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Server URL must start with https:// (http:// is only allowed for localhost).');
  }
  if (url.username || url.password) throw new Error('Server URL must not contain a username or password.');
  if (url.search || url.hash) throw new Error('Server URL must not contain a query string or fragment.');
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error('Server URL must use https:// for non-local servers (http:// is only allowed for localhost).');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function normalizeSiteUrl(value) {
  const raw = String(value ?? '').trim();
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Website URL must start with http:// or https://');
  }
  if (url.username || url.password) throw new Error('Website URL must not contain a username or password.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function readSettingsFile() {
  try {
    const raw = fs.readFileSync(settingsFile(), 'utf8').trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function initConfig() {
  config = { serverUrl: DEFAULT_SERVER_URL, siteUrl: DEFAULT_SITE_URL };
  const saved = readSettingsFile();
  if (saved && typeof saved.serverUrl === 'string') {
    try {
      config.serverUrl = normalizeServerUrl(saved.serverUrl);
    } catch (err) {
      console.warn(`[admin] ignoring saved serverUrl: ${err.message}`);
    }
  }
  if (saved && typeof saved.siteUrl === 'string') {
    try {
      config.siteUrl = normalizeSiteUrl(saved.siteUrl);
    } catch {
      // keep default
    }
  }
  if (process.env.NEWSPULSE_SERVER_URL) {
    try {
      config.serverUrl = normalizeServerUrl(process.env.NEWSPULSE_SERVER_URL);
    } catch (err) {
      console.warn(`[admin] ignoring NEWSPULSE_SERVER_URL: ${err.message}`);
    }
  }
  if (process.env.NEWSPULSE_SITE_URL) {
    try {
      config.siteUrl = normalizeSiteUrl(process.env.NEWSPULSE_SITE_URL);
    } catch {
      // keep default
    }
  }
}

// ---------- HTTP client ----------

function httpError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

async function serverRequest(pathname, { method = 'GET', body, token = '', timeout = JSON_LIMIT_TIMEOUT } = {}) {
  const base = config.serverUrl;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method,
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw httpError(`The website server at ${base} did not respond in time. Make sure the API server is running, then try again.`, 'SERVER_UNREACHABLE');
    }
    throw httpError(
      `Could not reach the website server at ${base}. Make sure the API server is running (cd server && npm start), then try again.`,
      'SERVER_UNREACHABLE'
    );
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON body
  }
  if (!res.ok) {
    const message = data?.message || data?.error || `Website server request failed (HTTP ${res.status}).`;
    throw httpError(message, res.status === 401 ? 'SERVER_AUTH' : 'SERVER_HTTP_ERROR', { status: res.status });
  }
  return data;
}

function clearSession() {
  session.authed = false;
  session.token = '';
  session.expiresAt = 0;
  session.user = null;
  session.lastActivity = 0;
}

function unlockSession(data) {
  const expiresAt = Date.parse(data?.expiresAt) || 0;
  if (!data?.token || !data?.user) throw new Error('The website server returned an invalid session.');
  session.authed = true;
  session.token = data.token;
  session.expiresAt = expiresAt || Date.now() + 60 * 60 * 1000;
  session.user = { id: data.user.id, username: data.user.username, role: data.user.role };
  session.lastActivity = Date.now();
  return { user: sessionUser(), authed: true };
}

function sessionUser() {
  return session.user ? { ...session.user } : null;
}

function sessionExpiredError() {
  return httpError('Your session is no longer valid. Sign in again.', 'AUTH_REQUIRED');
}

// Authenticated API call: a 401 from the server ends the local session so the UI returns to sign-in.
async function apiRequest(pathname, { method = 'GET', body, timeout = JSON_LIMIT_TIMEOUT } = {}) {
  try {
    return await serverRequest(pathname, { method, body, token: session.token, timeout });
  } catch (err) {
    if (err?.status === 401) {
      clearSession();
      throw sessionExpiredError();
    }
    throw err;
  }
}

async function fetchOwnerStatus(timeout = 3500) {
  const base = { url: config.serverUrl, reachable: false, enrolled: false, enrollmentOpen: false, ownerName: '', error: '' };
  try {
    const data = await serverRequest('/api/owner/status', { timeout });
    return {
      ...base,
      reachable: true,
      enrolled: Boolean(data.enrolled),
      enrollmentOpen: Boolean(data.enrollmentOpen),
      ownerName: data.ownerName || '',
    };
  } catch (err) {
    return { ...base, error: err.message || 'Could not reach the website server.' };
  }
}

// ---------- session helpers ----------

async function signInOwner(password, { dir = vaultDir(), keystore = safeStorage } = {}) {
  const unlocked = await unlockVault(dir, password, keystore);
  const challenge = await serverRequest('/api/owner/challenge', { timeout: 6000, token: '' });
  if (!challenge?.challenge) throw new Error('The website server did not return a sign-in challenge.');
  const signature = signOwnerChallenge(unlocked.privateKey, challenge.challenge);
  const data = await serverRequest('/api/owner/session', {
    method: 'POST',
    body: { challenge: challenge.challenge, signature },
    timeout: 6000,
  });
  return unlockSession(data);
}

async function revokeServerToken() {
  if (!session.token) return;
  const pathname = session.user?.role === 'owner' ? '/api/owner/logout' : '/api/auth/logout';
  try {
    await serverRequest(pathname, { method: 'POST', token: session.token, timeout: 2500 });
  } catch {
    // best effort: local session is cleared regardless
  }
}

function localizeBootstrap(data) {
  if (!data || typeof data !== 'object') return data;
  const out = { ...data, siteUrl: config.siteUrl, serverUrl: config.serverUrl, user: sessionUser() };
  if (data.settings && typeof data.settings === 'object') {
    const settings = { ...data.settings, settingsFile: settingsFile(), apiUrl: config.serverUrl };
    if (typeof settings.siteUrl === 'string' && settings.siteUrl) {
      try {
        config.siteUrl = normalizeSiteUrl(settings.siteUrl);
        out.siteUrl = config.siteUrl;
      } catch {
        // keep the local website URL
      }
    }
    settings.siteUrl = out.siteUrl;
    out.settings = settings;
  }
  return out;
}

async function bootstrapPayload() {
  return localizeBootstrap(await apiRequest('/api/studio/bootstrap', { timeout: 10000 }));
}

async function authStatusPayload() {
  const dir = vaultDir();
  const meta = readVaultMeta(dir, safeStorage);
  if (session.authed) {
    const expired = Date.now() >= session.expiresAt;
    const idle = Date.now() - session.lastActivity > SESSION_IDLE_MS;
    if (expired || idle) clearSession();
  }
  const server = await fetchOwnerStatus();
  return {
    authed: session.authed,
    user: sessionUser(),
    siteUrl: config.siteUrl,
    serverUrl: config.serverUrl,
    vaultExists: Boolean(vaultExists(dir)),
    ownerUsername: meta && !meta.unreadable ? meta.username : '',
    vaultUnreadable: Boolean(meta?.unreadable),
    server,
  };
}

// ---------- IPC wrappers ----------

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

const wrap = async (fn) => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    console.error('[admin]', err.message);
    return { ok: false, error: err.message || 'Unexpected error', ...(err.code ? { code: err.code } : {}) };
  }
};

// Auth endpoints only require a trusted renderer; everything else also requires a live unlocked session.
function authHandler(fn) {
  return async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized request.' };
    return wrap(() => fn(...args));
  };
}

function authRequired(error = 'Authentication required. Sign in to continue.') {
  return { ok: false, error, code: 'AUTH_REQUIRED' };
}

// Passes { id, username, role } to fn. Owner-only and reviewer-only routes are also enforced by the server;
// checking here keeps the desktop UI honest even before a request is made.
function guard(fn, { owner = false, reviewer = false } = {}) {
  return async (event, ...args) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized request.' };
    if (!session.authed || !session.token) return authRequired();
    if (Date.now() >= session.expiresAt) {
      clearSession();
      return authRequired('Your session has expired. Sign in again.');
    }
    if (Date.now() - session.lastActivity > SESSION_IDLE_MS) {
      clearSession();
      return authRequired('Session locked after inactivity. Sign in again.');
    }
    const role = session.user?.role;
    if (owner && role !== 'owner') {
      return { ok: false, error: 'Owner permission is required for this action.', code: 'FORBIDDEN' };
    }
    if (reviewer && !['owner', 'moderator'].includes(role)) {
      return { ok: false, error: 'Owner or moderator permission is required for this action.', code: 'FORBIDDEN' };
    }
    session.lastActivity = Date.now();
    return wrap(() => fn(sessionUser(), ...args));
  };
}

const ownerOnly = (fn) => guard(fn, { owner: true });
const reviewerOnly = (fn) => guard(fn, { reviewer: true });

function registerIpc() {
  // ---------- auth ----------

  ipcMain.handle('admin:auth:status', authHandler(() => authStatusPayload()));

  // One-time owner setup: creates the local encrypted vault, enrolls only the public key on the server,
  // unlocks the vault and signs in with the new owner key.
  ipcMain.handle('admin:auth:setup', authHandler(async (payload = {}) => {
    const dir = vaultDir();
    if (vaultExists(dir)) throw new Error('An owner vault already exists on this computer. Sign in as the owner instead.');
    const username = typeof payload.username === 'string' ? payload.username.trim() : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    const enrollmentCode = typeof payload.enrollmentCode === 'string' ? payload.enrollmentCode.trim() : '';
    if (!enrollmentCode) throw new Error('Enter the one-time owner enrollment code from the website server.');

    const created = await createVault(dir, { username, password }, safeStorage);
    try {
      await serverRequest('/api/owner/enroll', {
        method: 'POST',
        body: { token: enrollmentCode, publicKey: created.publicKey, username: created.username },
        timeout: 8000,
      });
    } catch (err) {
      deleteVault(dir);
      throw err;
    }
    try {
      return await signInOwner(password);
    } catch (err) {
      throw new Error(`The owner was enrolled on the server, but automatic sign-in failed: ${err.message} Sign in with your owner password.`);
    }
  }));

  ipcMain.handle('admin:auth:login', authHandler(async (payload = {}) => {
    const mode = payload.mode === 'member' ? 'member' : 'owner';
    const password = typeof payload.password === 'string' ? payload.password : '';
    if (!password) throw new Error('Enter your password.');
    if (mode === 'owner') {
      if (!vaultExists(vaultDir())) throw new Error('No owner vault exists on this computer yet. Create the owner account first.');
      return signInOwner(password);
    }
    const username = typeof payload.username === 'string' ? payload.username.trim() : '';
    if (!username) throw new Error('Enter your username and password.');
    const data = await serverRequest('/api/auth/login', { method: 'POST', body: { username, password }, timeout: 8000 });
    return unlockSession(data);
  }));

  ipcMain.handle('admin:auth:lock', authHandler(async () => {
    await revokeServerToken();
    clearSession();
    return { locked: true };
  }));

  ipcMain.handle('admin:auth:changePassword', guard(async (ctx, payload = {}) => {
    const currentPassword = typeof payload.currentPassword === 'string' ? payload.currentPassword : '';
    const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
    if (!currentPassword) throw new Error('Enter your current password.');
    if (ctx.role === 'owner') {
      await changeVaultPassword(vaultDir(), { currentPassword, newPassword, username: ctx.username }, safeStorage);
      return { user: sessionUser() };
    }
    let data;
    try {
      data = await serverRequest('/api/auth/change-password', {
        method: 'POST',
        token: session.token,
        body: { currentPassword, newPassword },
      });
    } catch (err) {
      if (err?.status === 401 && /current password/i.test(err.message || '')) throw err;
      if (err?.status === 401) {
        clearSession();
        throw sessionExpiredError();
      }
      throw err;
    }
    session.token = data.token;
    session.expiresAt = Date.parse(data.expiresAt) || session.expiresAt;
    session.user = { id: data.user.id, username: data.user.username, role: data.user.role };
    return { user: sessionUser() };
  }));

  // ---------- bootstrap / articles ----------

  ipcMain.handle('admin:bootstrap', guard(() => bootstrapPayload()));
  ipcMain.handle('admin:reconnect', guard(() => bootstrapPayload()));

  ipcMain.handle('admin:list', guard(async (ctx, params = {}) => {
    const query = new URLSearchParams();
    const { q = '', category = '', sort = 'latest', page = 1, limit = 8, status = '' } = params || {};
    if (q) query.set('q', String(q));
    if (category) query.set('category', String(category));
    if (sort) query.set('sort', String(sort));
    if (status) query.set('status', String(status));
    query.set('page', String(page));
    query.set('limit', String(limit));
    return apiRequest(`/api/studio/articles?${query.toString()}`);
  }));

  ipcMain.handle('admin:get', guard((ctx, id) => apiRequest(`/api/studio/articles/${encodeURIComponent(String(id ?? ''))}`)));

  ipcMain.handle('admin:save', guard(async (ctx, payload = {}) => {
    const article = payload?.article;
    if (payload?.id) {
      return apiRequest(`/api/studio/articles/${encodeURIComponent(String(payload.id))}`, {
        method: 'PUT',
        body: { article },
        timeout: 12000,
      });
    }
    return apiRequest('/api/studio/articles', { method: 'POST', body: { article }, timeout: 12000 });
  }));

  ipcMain.handle('admin:approve', reviewerOnly((ctx, id) =>
    apiRequest(`/api/studio/articles/${encodeURIComponent(String(id ?? ''))}/approve`, { method: 'POST', body: {} })
  ));

  ipcMain.handle('admin:reject', reviewerOnly((ctx, payload = {}) =>
    apiRequest(`/api/studio/articles/${encodeURIComponent(String(payload?.id ?? ''))}/reject`, {
      method: 'POST',
      body: { reason: typeof payload?.reason === 'string' ? payload.reason : '' },
    })
  ));

  ipcMain.handle('admin:delete', ownerOnly((ctx, id) =>
    apiRequest(`/api/studio/articles/${encodeURIComponent(String(id ?? ''))}`, { method: 'DELETE' })
  ));

  ipcMain.handle('admin:openExternal', guard(async (ctx, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be opened.');
    await shell.openExternal(url);
    return { opened: url };
  }));

  // ---------- database settings (owner only) ----------

  ipcMain.handle('admin:settings:get', ownerOnly(async () => {
    const data = await bootstrapPayload();
    return data.settings || null;
  }));

  ipcMain.handle('admin:settings:test', ownerOnly((ctx, payload = {}) =>
    apiRequest('/api/studio/database/test', {
      method: 'POST',
      body: { uri: payload?.uri, database: payload?.database },
      timeout: 12000,
    })
  ));

  ipcMain.handle('admin:settings:save', ownerOnly(async (ctx, payload = {}) => {
    const data = await apiRequest('/api/studio/database', {
      method: 'PUT',
      body: { uri: payload?.uri, database: payload?.database },
      timeout: 15000,
    });
    return localizeBootstrap(data);
  }));

  ipcMain.handle('admin:settings:reset', ownerOnly(async () => {
    const data = await apiRequest('/api/studio/database/reset', { method: 'POST', body: {}, timeout: 15000 });
    return localizeBootstrap(data);
  }));

  ipcMain.handle('admin:db:overview', ownerOnly(() => apiRequest('/api/studio/database/overview', { timeout: 12000 })));

  // ---------- team members (owner only; moderator / writer roles only) ----------

  // The owner account is permanent: never forward an attempt to edit, disable, reset or delete it.
  const memberId = (value) => {
    const id = String(value ?? '');
    if (id.startsWith('owner:')) throw new Error('The owner account cannot be modified, disabled, or deleted.');
    return encodeURIComponent(id);
  };

  ipcMain.handle('admin:users:list', ownerOnly(() => apiRequest('/api/studio/users')));

  ipcMain.handle('admin:users:create', ownerOnly((ctx, payload = {}) =>
    apiRequest('/api/studio/users', {
      method: 'POST',
      body: { username: payload?.username, password: payload?.password, role: payload?.role },
    })
  ));

  ipcMain.handle('admin:users:update', ownerOnly((ctx, payload = {}) =>
    apiRequest(`/api/studio/users/${memberId(payload?.id)}`, {
      method: 'PATCH',
      body: { role: payload?.role, active: payload?.active },
    })
  ));

  ipcMain.handle('admin:users:resetPassword', ownerOnly((ctx, payload = {}) =>
    apiRequest(`/api/studio/users/${memberId(payload?.id)}/reset-password`, {
      method: 'POST',
      body: { newPassword: payload?.newPassword },
    })
  ));

  ipcMain.handle('admin:users:delete', ownerOnly((ctx, id) =>
    apiRequest(`/api/studio/users/${memberId(id)}`, { method: 'DELETE' })
  ));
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

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerIpc();
  initConfig();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  clearSession();
});
