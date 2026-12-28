import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { config, ENV_PATH } from './config.js';

// Never print credentials embedded in a connection string.
export function redactUri(uri) {
  return String(uri).replace(/^(mongodb(?:\+srv)?:\/\/)[^@/\s]+@/i, '$1***@');
}

export function redactMessage(message) {
  return String(message).replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1***@');
}

export async function connectDB() {
  if (!config.mongoUri) {
    throw new Error('MONGODB_URI is missing. Add your local MongoDB connection string to server/.env.');
  }
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    throw new Error(
      `Could not connect to MongoDB at ${redactUri(config.mongoUri)}. ` +
        'Make sure your local MongoDB server is running (check it in MongoDB Compass or start the MongoDB service), ' +
        `then try again. (${redactMessage(err.message)})`
    );
  }
  console.log(`[db] connected to ${redactUri(config.mongoUri)}`);
}

function ensurePrivateMode(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best effort on platforms without POSIX permissions
  }
}

// Rewrites `KEY=value` lines in server/.env. Values must be single-line; the file is kept owner-only (0600).
export function writeEnvValues(updates, { remove = [] } = {}) {
  let content = '';
  try {
    content = fs.readFileSync(ENV_PATH, 'utf8');
  } catch {
    content = '';
  }
  for (const [key, value] of Object.entries(updates || {})) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error('Invalid environment key.');
    const clean = String(value ?? '');
    if (/[\r\n\x00]/.test(clean)) throw new Error(`${key} must not contain line breaks.`);
    const line = `${key}=${clean}`;
    const rx = new RegExp(`^${key}=.*$`, 'm');
    content = rx.test(content) ? content.replace(rx, () => line) : `${content ? `${content.replace(/\s*$/, '')}\n` : ''}${line}\n`;
  }
  for (const key of remove) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error('Invalid environment key.');
    content = content.replace(new RegExp(`^${key}=.*\\n?`, 'gm'), '');
  }
  fs.mkdirSync(path.dirname(ENV_PATH), { recursive: true });
  fs.writeFileSync(ENV_PATH, content.endsWith('\n') || !content ? content : `${content}\n`, { mode: 0o600 });
  ensurePrivateMode(ENV_PATH);
}

export { ensurePrivateMode, ENV_PATH };

// Rewrites only the MONGODB_URI line so restarts keep using the switched database.
export function writeMongoUriToEnv(uri) {
  if (typeof uri !== 'string' || /[\r\n\x00\s]/.test(uri) || !/^mongodb(\+srv)?:\/\/[^\s]+$/i.test(uri)) {
    throw new Error('Invalid MongoDB connection URI.');
  }
  writeEnvValues({ MONGODB_URI: uri });
}

export function requireDb() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw Object.assign(new Error('Database is not connected.'), { status: 503 });
  }
  return mongoose.connection.db;
}

export function parseMongoUri(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Connection URI is required.');
  if (/[\r\n\x00]/.test(raw)) throw new Error('Connection URI must not contain line breaks.');
  if (/\s/.test(raw)) throw new Error('Connection URI must not contain spaces.');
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

export function validateDbName(name) {
  const value = String(name ?? '').trim();
  if (!value) throw new Error('Database name is required.');
  if (value.length > 60) throw new Error('Database name must be 60 characters or fewer.');
  if (/[\/\\. "$*<>:|?\x00]/.test(value) || value.startsWith('system.')) {
    throw new Error('Database name contains characters that are not allowed (/ \\ . " $ * < > : | ? spaces).');
  }
  return value;
}

export function normalizeDbTarget({ uri, database } = {}, fallbackDb = config.defaultDbName) {
  const parsed = parseMongoUri(uri);
  const dbName = validateDbName(String(database ?? '').trim() || parsed.pathDb || fallbackDb);
  return { serverUri: parsed.serverUri, database: dbName };
}

export function fullUriFor(target) {
  const [base, query] = target.serverUri.split('?');
  return `${base}/${target.database}${query ? `?${query}` : ''}`;
}

export function displayHost(uri) {
  try {
    const parsed = new URL(String(uri).replace(/^mongodb(\+srv)?:\/\//i, 'http://'));
    const hosts = parsed.hostname + (parsed.port ? `:${parsed.port}` : '');
    return hosts;
  } catch {
    return 'MongoDB';
  }
}

async function probeServer(serverUri, timeout = 5000) {
  let probe;
  try {
    probe = await mongoose.createConnection(serverUri, { serverSelectionTimeoutMS: timeout }).asPromise();
    await probe.db.admin().command({ ping: 1 });
    return probe;
  } catch (err) {
    if (probe) await probe.close().catch(() => {});
    throw new Error(
      `Could not connect to MongoDB at ${displayHost(serverUri)}. ` +
        `Make sure the server is running, then try again. (${redactMessage(err.message)})`
    );
  }
}

// Switches the live Mongoose connection (used by the website) to another database.
export async function switchDatabase(uri) {
  if (typeof uri !== 'string' || /[\r\n\x00\s]/.test(uri) || !/^mongodb(\+srv)?:\/\/[^\s]+$/i.test(uri)) {
    throw new Error('Invalid MongoDB connection URI.');
  }
  const probe = await probeServer(uri);
  await probe.close().catch(() => {});

  const previous = config.mongoUri;
  await mongoose.disconnect();
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    await mongoose.connect(previous, { serverSelectionTimeoutMS: 5000 }).catch(() => {});
    throw new Error(`Could not switch to the new MongoDB database. (${redactMessage(err.message)})`);
  }
  config.mongoUri = uri;
  console.log(`[db] switched to ${redactUri(uri)}`);
  return {
    database: mongoose.connection.name,
    uri: redactUri(uri),
    articles: await mongoose.connection.db.collection('articles').countDocuments().catch(() => 0),
  };
}

export default { connectDB, writeMongoUriToEnv, switchDatabase, redactUri };
