import { ObjectId } from 'mongodb';
import {
  normalizeUsername,
  validateUsername,
  validatePassword,
  hashPassword,
  verifyPassword,
  verifyDummy,
} from './auth.js';

const USERS_COLLECTION = 'users';
const ROLES = ['admin', 'user'];
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60_000;
const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);

function parseUserId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new Error('Invalid user id.');
  return new ObjectId(id);
}

function toPublicUser(doc) {
  return {
    id: String(doc._id),
    username: doc.username,
    role: doc.role === 'admin' ? 'admin' : 'user',
    active: doc.active !== false,
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
    lastLoginAt: iso(doc.lastLoginAt),
    createdBy: doc.createdBy || null,
  };
}

export function createUserService({ getDb }) {
  const indexedDbs = new WeakSet();

  const collection = () => {
    const db = getDb();
    if (!db) throw new Error('Database is not connected. Open Database settings to fix the connection.');
    return db.collection(USERS_COLLECTION);
  };

  async function ensureIndexes() {
    const col = collection();
    if (indexedDbs.has(col)) return;
    await col.createIndex({ usernameLower: 1 }, { unique: true, name: 'usernameLower_unique' });
    indexedDbs.add(col);
  }

  async function countUsers() {
    await ensureIndexes();
    return collection().countDocuments();
  }

  async function findDocById(id) {
    const _id = parseUserId(id);
    return collection().findOne({ _id });
  }

  async function ensureAnotherActiveAdmin(excludeId, message) {
    const other = await collection().findOne(
      { _id: { $ne: excludeId }, role: 'admin', active: { $ne: false } },
      { projection: { _id: 1 } }
    );
    if (!other) throw new Error(message);
  }

  async function setup({ username, password } = {}) {
    if ((await countUsers()) > 0) {
      throw new Error('An administrator account already exists. Sign in with your credentials.');
    }
    const cleanUsername = normalizeUsername(username);
    const usernameError = validateUsername(cleanUsername);
    if (usernameError) throw new Error(usernameError);
    const passwordError = validatePassword(password, cleanUsername);
    if (passwordError) throw new Error(passwordError);

    const now = new Date();
    const doc = {
      username: cleanUsername,
      usernameLower: cleanUsername.toLowerCase(),
      role: 'admin',
      active: true,
      password: await hashPassword(password),
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
      passwordChangedAt: now,
      lastLoginAt: null,
      createdBy: null,
    };
    try {
      const res = await collection().insertOne(doc);
      return toPublicUser({ ...doc, _id: res.insertedId });
    } catch (err) {
      if (err?.code === 11000) throw new Error('An account with this username already exists.');
      throw err;
    }
  }

  async function login({ username, password } = {}) {
    await ensureIndexes();
    const cleanUsername = normalizeUsername(username);
    const pass = typeof password === 'string' ? password : '';
    if (!cleanUsername || !pass) throw new Error('Enter your username and password.');

    const doc = await collection().findOne({ usernameLower: cleanUsername.toLowerCase() });
    if (!doc) {
      await verifyDummy(pass);
      throw new Error('Invalid username or password.');
    }

    const now = Date.now();
    const lockedUntil = doc.lockedUntil ? new Date(doc.lockedUntil).getTime() : 0;
    if (lockedUntil > now) {
      throw new Error(`Too many failed attempts. Try again in ${Math.ceil((lockedUntil - now) / 1000)}s.`);
    }

    const ok = await verifyPassword(pass, doc.password);
    if (!ok) {
      const attempts = (lockedUntil ? 0 : doc.failedAttempts || 0) + 1;
      if (attempts >= MAX_FAILED_ATTEMPTS) {
        await collection().updateOne(
          { _id: doc._id },
          { $set: { failedAttempts: 0, lockedUntil: new Date(now + LOCKOUT_MS) } }
        );
        throw new Error(`Too many failed attempts. Try again in ${Math.ceil(LOCKOUT_MS / 1000)}s.`);
      }
      await collection().updateOne({ _id: doc._id }, { $set: { failedAttempts: attempts, lockedUntil: null } });
      const left = MAX_FAILED_ATTEMPTS - attempts;
      throw new Error(`Invalid username or password. ${left} attempt${left === 1 ? '' : 's'} left before a temporary lock.`);
    }

    if (doc.active === false) throw new Error('This account is disabled. Contact an administrator.');

    await collection().updateOne(
      { _id: doc._id },
      { $set: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } }
    );
    return toPublicUser({ ...doc, lastLoginAt: new Date() });
  }

  async function changePassword(userId, { currentPassword, newPassword } = {}) {
    const doc = await findDocById(userId);
    if (!doc) throw new Error('Account not found.');
    const ok = await verifyPassword(typeof currentPassword === 'string' ? currentPassword : '', doc.password);
    if (!ok) throw new Error('Current password is incorrect.');
    const passwordError = validatePassword(newPassword, doc.username);
    if (passwordError) throw new Error(passwordError);
    if (newPassword === currentPassword) throw new Error('New password must be different from the current one.');

    const now = new Date();
    const passwordData = await hashPassword(newPassword);
    await collection().updateOne(
      { _id: doc._id },
      {
        $set: {
          password: passwordData,
          passwordChangedAt: now,
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        },
      }
    );
    return toPublicUser({ ...doc, updatedAt: now });
  }

  async function list() {
    const docs = await collection().find({}).sort({ createdAt: 1 }).toArray();
    return docs.map(toPublicUser);
  }

  async function create(actor, { username, password, role } = {}) {
    await ensureIndexes();
    const cleanUsername = normalizeUsername(username);
    const usernameError = validateUsername(cleanUsername);
    if (usernameError) throw new Error(usernameError);
    const passwordError = validatePassword(password, cleanUsername);
    if (passwordError) throw new Error(passwordError);
    const nextRole = role === undefined || role === '' ? 'user' : role;
    if (!ROLES.includes(nextRole)) throw new Error('Invalid role.');

    const now = new Date();
    const doc = {
      username: cleanUsername,
      usernameLower: cleanUsername.toLowerCase(),
      role: nextRole,
      active: true,
      password: await hashPassword(password),
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
      passwordChangedAt: now,
      lastLoginAt: null,
      createdBy: actor.username,
    };
    try {
      const res = await collection().insertOne(doc);
      return toPublicUser({ ...doc, _id: res.insertedId });
    } catch (err) {
      if (err?.code === 11000) throw new Error('A user with this username already exists.');
      throw err;
    }
  }

  async function update(actorId, { id, role, active } = {}) {
    const target = await findDocById(id);
    if (!target) throw new Error('User not found.');
    const nextRole = role === undefined ? target.role : role;
    if (!ROLES.includes(nextRole)) throw new Error('Invalid role.');
    const nextActive = active === undefined ? target.active !== false : Boolean(active);
    const targetId = String(target._id);
    const wasActiveAdmin = target.role === 'admin' && target.active !== false;
    const willBeActiveAdmin = nextRole === 'admin' && nextActive;

    if (targetId === actorId && (!willBeActiveAdmin || !nextActive)) {
      throw new Error('You cannot remove your own administrator access.');
    }
    if (wasActiveAdmin && !willBeActiveAdmin) {
      await ensureAnotherActiveAdmin(target._id, 'At least one active administrator is required.');
    }

    const now = new Date();
    await collection().updateOne({ _id: target._id }, { $set: { role: nextRole, active: nextActive, updatedAt: now } });
    return toPublicUser({ ...target, role: nextRole, active: nextActive, updatedAt: now });
  }

  async function resetPassword(actor, { id, newPassword } = {}) {
    const target = await findDocById(id);
    if (!target) throw new Error('User not found.');
    const passwordError = validatePassword(newPassword, target.username);
    if (passwordError) throw new Error(passwordError);

    const now = new Date();
    await collection().updateOne(
      { _id: target._id },
      {
        $set: {
          password: await hashPassword(newPassword),
          passwordChangedAt: now,
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        },
      }
    );
    return toPublicUser({ ...target, updatedAt: now });
  }

  async function remove(actorId, id) {
    const target = await findDocById(id);
    if (!target) throw new Error('User not found.');
    if (String(target._id) === actorId) throw new Error('You cannot delete your own account.');
    if (target.role === 'admin' && target.active !== false) {
      await ensureAnotherActiveAdmin(target._id, 'At least one active administrator is required.');
    }
    await collection().deleteOne({ _id: target._id });
    return { id: String(target._id) };
  }

  return {
    ensureIndexes,
    countUsers,
    setup,
    login,
    findById: findDocById,
    changePassword,
    list,
    create,
    update,
    resetPassword,
    remove,
  };
}
