import { Router } from 'express';
import {
  isOwnerEnrolled,
  currentOwner,
  createOwnerChallenge,
  loginOwner,
  enrollOwner,
  rotateOwnerKey,
  revokeToken,
  issueToken,
  OWNER_TOKEN_TTL_MS,
} from '../auth.js';
import { createLimiter, clientIp } from '../rateLimit.js';
import { authenticate } from '../middleware.js';

const router = Router();

const enrollLimiter = createLimiter({ windowMs: 15 * 60_000, max: 10 });
const sessionLimiter = createLimiter({ windowMs: 60_000, max: 20 });
const challengeLimiter = createLimiter({ windowMs: 60_000, max: 30 });

function limitOr429(limiter, key, res) {
  const result = limiter(key);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfter));
    res.status(429).json({ message: 'Too many attempts. Please try again later.' });
    return false;
  }
  return true;
}

export function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ message: 'Owner permission is required for this action.' });
  }
  return next();
}

router.get('/status', (req, res) => {
  const owner = currentOwner();
  res.json({
    enrolled: Boolean(owner),
    enrollmentOpen: !isOwnerEnrolled(),
    ownerName: owner?.username || '',
    tokenTtlMinutes: Math.round(OWNER_TOKEN_TTL_MS / 60_000),
  });
});

router.get('/challenge', (req, res) => {
  if (!limitOr429(challengeLimiter, clientIp(req), res)) return;
  if (!isOwnerEnrolled()) {
    return res.status(409).json({ message: 'No owner is enrolled on this server yet.' });
  }
  return res.json(createOwnerChallenge());
});

router.post('/enroll', (req, res) => {
  if (!limitOr429(enrollLimiter, clientIp(req), res)) return;
  try {
    const { token, publicKey, username } = req.body || {};
    const owner = enrollOwner({ token, publicKey, username });
    return res.status(201).json({ ok: true, owner: { username: owner.username, kid: owner.kid } });
  } catch (err) {
    return res.status(err.status || 400).json({ message: err.message || 'Could not enroll the owner.' });
  }
});

router.post('/session', (req, res) => {
  if (!limitOr429(sessionLimiter, clientIp(req), res)) return;
  try {
    const { challenge, signature } = req.body || {};
    const session = loginOwner({ challenge, signature });
    return res.json(session);
  } catch (err) {
    return res.status(err.status || 401).json({ message: err.message || 'Owner sign-in failed.' });
  }
});

router.post('/logout', (req, res) => {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (match) revokeToken(match[1]);
  res.json({ ok: true });
});

router.post('/rotate', authenticate, (req, res) => {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ message: 'Owner permission is required for this action.' });
  }
  try {
    const { publicKey } = req.body || {};
    const result = rotateOwnerKey({ publicKey });
    // Every previously issued owner token is now invalid (its key fingerprint no longer matches).
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    if (match) revokeToken(match[1]);
    const owner = currentOwner();
    const { token, expiresAt } = issueToken(
      { sub: `owner:${result.kid}`, username: owner.username, role: 'owner', kid: result.kid },
      OWNER_TOKEN_TTL_MS
    );
    return res.json({ ok: true, kid: result.kid, token, expiresAt, user: { id: `owner:${result.kid}`, username: owner.username, role: 'owner' } });
  } catch (err) {
    return res.status(err.status || 400).json({ message: err.message || 'Could not rotate the owner key.' });
  }
});

export default router;
