import mongoose from 'mongoose';
import { normalizeRole, ROLES, httpError } from './auth.js';
import {
  normalizeUsername,
  validateUsername,
  validatePassword,
  hashPassword,
  verifyPassword,
  verifyDummy,
} from './passwords.js';

const USERS_COLLECTION = 'users';
const ASSIGNABLE_ROLES = ['moderator', 'writer'];
const indexedDbs = new WeakSet();
const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);

function collection() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw httpError('Database is not connected.', 503);
  }
  return mongoose.connection.db.collection(USERS_COLLECTION);
}

function parseUserId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw httpError('Invalid user id.', 400);
  return new mongoose.Types.ObjectId(id);
}

function sessionVersionOf(doc) {
  return Number.isInteger(doc?.sessionVersion) && doc.sessionVersion > 0 ? doc.sessionVersion : 1;
}

export function toPublicUser(doc) {
  return {
    id: String(doc._id),
    username: doc.username,
    role: normalizeRole(doc.role),
    active: doc.active !== false,
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
    lastLoginAt: iso(doc.lastLoginAt),
    createdBy: doc.createdBy || null,
  };
}

export async function ensureUserIndexes() {
  const col = collection();
  if (indexedDbs.has(col)) return;
  await col.createIndex({ usernameLower: 1 }, { unique: true, name: 'usernameLower_unique' });
  indexedDbs.add(col);
}

// Rewrites legacy roles: the owner is never stored in the website database.
export async function migrateLegacyRoles() {
  const col = collection();
  const now = new Date();
  // Unknown roles (including a previously stored "owner") are disabled and downgraded to writer.
  await col.updateMany(
    { role: { $nin: ['admin', 'user', 'moderator', 'writer'] } },
    { $set: { role: 'writer', active: false, updatedAt: now, sessionVersion: 1 } }
  );
  await col.updateMany({ role: 'admin' }, { $set: { role: 'moderator', updatedAt: now } });
  await col.updateMany({ role: 'user' }, { $set: { role: 'writer', updatedAt: now } });
  await col.updateMany({ sessionVersion: { $exists: false } }, { $set: { sessionVersion: 1 } });
}

export async function findUserDocById(id) {
  return collection().findOne({ _id: parseUserId(id) });
}

export async function verifyMemberCredentials({ username, password } = {}) {
  await ensureUserIndexes();
  const cleanUsername = normalizeUsername(username);
  const pass = typeof password === 'string' ? password : '';
  if (!cleanUsername || !pass) throw httpError('Enter your username and password.', 400);
  const col = collection();
  const doc = await col.findOne({ usernameLower: cleanUsername.toLowerCase() });
  if (!doc) {
    await verifyDummy(pass);
    throw httpError('Invalid username or password.', 401);
  }
  const ok = await verifyPassword(pass, doc.password);
  if (!ok) {
    await verifyDummy(pass);
    throw httpError('Invalid username or password.', 401);
  }
  if (doc.active === false) throw httpError('This account is disabled. Contact the owner.', 403);

  const migratedRole = normalizeRole(doc.role);
  const patch = { lastLoginAt: new Date() };
  if (doc.role !== migratedRole) patch.role = migratedRole;
  if (!Number.isInteger(doc.sessionVersion)) patch.sessionVersion = 1;
  await col.updateOne({ _id: doc._id }, { $set: patch });
  return { ...doc, ...patch, role: migratedRole };
}

export async function findMemberForSession(id, tokenSessionVersion) {
  let _id;
  try {
    _id = new mongoose.Types.ObjectId(id);
  } catch {
    return null;
  }
  const doc = await collection().findOne({ _id });
  if (!doc || doc.active === false) return null;
  const role = normalizeRole(doc.role);
  if (!ASSIGNABLE_ROLES.includes(role)) return null;
  if (sessionVersionOf(doc) !== tokenSessionVersion) return null;
  return { id: String(doc._id), username: doc.username, role, sessionVersion: sessionVersionOf(doc) };
}

export async function listMembers() {
  const docs = await collection().find({}).sort({ createdAt: 1 }).toArray();
  return docs.map(toPublicUser);
}

function cleanRole(role) {
  if (!ASSIGNABLE_ROLES.includes(role)) {
    throw httpError('Invalid role. Only moderator or writer can be assigned.', 400);
  }
  return role;
}

export async function createMember(actor, { username, password, role } = {}) {
  await ensureUserIndexes();
  const cleanUsername = normalizeUsername(username);
  const usernameError = validateUsername(cleanUsername);
  if (usernameError) throw httpError(usernameError, 400);
  const passwordError = validatePassword(password, cleanUsername);
  if (passwordError) throw httpError(passwordError, 400);
  const nextRole = cleanRole(role === undefined || role === '' ? 'writer' : role);

  const now = new Date();
  const doc = {
    username: cleanUsername,
    usernameLower: cleanUsername.toLowerCase(),
    role: nextRole,
    active: true,
    password: await hashPassword(password),
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
    passwordChangedAt: now,
    lastLoginAt: null,
    createdBy: actor?.username || null,
  };
  try {
    const res = await collection().insertOne(doc);
    return toPublicUser({ ...doc, _id: res.insertedId });
  } catch (err) {
    if (err?.code === 11000) throw httpError('A user with this username already exists.', 409);
    throw err;
  }
}

export async function updateMember(actor, { id, role, active } = {}) {
  const target = await findUserDocById(id);
  if (!target) throw httpError('User not found.', 404);
  const nextRole = role === undefined ? normalizeRole(target.role) : cleanRole(role);
  const nextActive = active === undefined ? target.active !== false : Boolean(active);
  if (nextRole === 'owner') throw httpError('The owner role cannot be assigned.', 400);

  const now = new Date();
  const securityChanged = nextRole !== target.role || nextActive !== (target.active !== false);
  const patch = { role: nextRole, active: nextActive, updatedAt: now };
  if (securityChanged) patch.sessionVersion = sessionVersionOf(target) + 1;
  await collection().updateOne({ _id: target._id }, { $set: patch });
  return toPublicUser({ ...target, ...patch });
}

export async function resetMemberPassword(actor, { id, newPassword } = {}) {
  const target = await findUserDocById(id);
  if (!target) throw httpError('User not found.', 404);
  const passwordError = validatePassword(newPassword, target.username);
  if (passwordError) throw httpError(passwordError, 400);
  const now = new Date();
  const patch = {
    password: await hashPassword(newPassword),
    passwordChangedAt: now,
    sessionVersion: sessionVersionOf(target) + 1,
    updatedAt: now,
  };
  await collection().updateOne({ _id: target._id }, { $set: patch });
  return toPublicUser({ ...target, ...patch });
}

export async function removeMember(actorId, id) {
  const target = await findUserDocById(id);
  if (!target) throw httpError('User not found.', 404);
  await collection().deleteOne({ _id: target._id });
  return { id: String(target._id) };
}

export async function changeMemberPassword(userId, { currentPassword, newPassword } = {}) {
  const doc = await findUserDocById(userId);
  if (!doc) throw httpError('Account not found.', 404);
  const ok = await verifyPassword(typeof currentPassword === 'string' ? currentPassword : '', doc.password);
  if (!ok) throw httpError('Current password is incorrect.', 401);
  const passwordError = validatePassword(newPassword, doc.username);
  if (passwordError) throw httpError(passwordError, 400);
  if (newPassword === currentPassword) throw httpError('New password must be different from the current one.', 400);
  const now = new Date();
  const patch = {
    password: await hashPassword(newPassword),
    passwordChangedAt: now,
    sessionVersion: sessionVersionOf(doc) + 1,
    updatedAt: now,
    lastLoginAt: now,
  };
  await collection().updateOne({ _id: doc._id }, { $set: patch });
  return {
    id: String(doc._id),
    username: doc.username,
    role: normalizeRole(doc.role),
    sessionVersion: patch.sessionVersion,
    passwordChangedAt: now,
  };
}

export { ROLES, ASSIGNABLE_ROLES };
