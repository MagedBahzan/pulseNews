import { Router } from 'express';
import {
  issueToken,
  revokeToken,
  MEMBER_TOKEN_TTL_MS,
  normalizeRole,
  httpError,
} from '../auth.js';
import { verifyMemberCredentials, changeMemberPassword } from '../users.js';
import { normalizeUsername } from '../passwords.js';
import { createLimiter, clientIp } from '../rateLimit.js';
import { authenticate } from '../middleware.js';

const router = Router();

// Failures are limited per client IP + username in memory only; accounts are never locked in the database,
// so an attacker cannot lock a moderator or writer out from another address.
const loginLimiter = createLimiter({ windowMs: 10 * 60_000, max: 10 });

router.post('/login', async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    const cleanUsername = normalizeUsername(username).toLowerCase().slice(0, 40);
    const key = `${clientIp(req)}|${cleanUsername}`;
    const limit = loginLimiter(key);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter));
      return res.status(429).json({ message: 'Too many sign-in attempts. Please try again later.' });
    }
    if (!cleanUsername || typeof password !== 'string' || !password) {
      throw httpError('Enter your username and password.', 400);
    }
    const doc = await verifyMemberCredentials({ username, password });
    const role = normalizeRole(doc.role);
    const sv = Number.isInteger(doc.sessionVersion) ? doc.sessionVersion : 1;
    const { token, expiresAt } = issueToken({ sub: String(doc._id), username: doc.username, role, sv }, MEMBER_TOKEN_TTL_MS);
    return res.json({
      token,
      expiresAt,
      user: { id: String(doc._id), username: doc.username, role },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', (req, res) => {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (match) revokeToken(match[1]);
  res.json({ ok: true });
});

router.post('/change-password', authenticate, async (req, res, next) => {
  try {
    if (!req.user || req.user.role === 'owner') {
      throw httpError('This endpoint is for team member accounts. The owner password is changed locally in the desktop vault.', 400);
    }
    const { currentPassword, newPassword } = req.body || {};
    const updated = await changeMemberPassword(req.user.id, { currentPassword, newPassword });
    // Password change bumps sessionVersion: every older token (including this one) is invalidated.
    const { token, expiresAt } = issueToken(
      { sub: updated.id, username: updated.username, role: updated.role, sv: updated.sessionVersion },
      MEMBER_TOKEN_TTL_MS
    );
    return res.json({ token, expiresAt, user: { id: updated.id, username: updated.username, role: updated.role } });
  } catch (err) {
    return next(err);
  }
});

export default router;
