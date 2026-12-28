import { verifyToken, currentOwner, MEMBER_ROLES } from './auth.js';
import { findMemberForSession } from './users.js';

// Verifies the bearer token. Owner tokens are checked against the enrolled public key fingerprint;
// member tokens are re-checked against the database on every request (active flag, role, sessionVersion).
export async function authenticate(req, res, next) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!match) return res.status(401).json({ message: 'Authentication required.' });
  const payload = verifyToken(match[1]);
  if (!payload) return res.status(401).json({ message: 'Session expired or invalid. Sign in again.' });

  try {
    if (payload.role === 'owner') {
      const owner = currentOwner();
      if (!owner || payload.kid !== owner.kid || payload.sub !== `owner:${owner.kid}`) {
        return res.status(401).json({ message: 'Owner session is no longer valid. Sign in again.' });
      }
      req.token = match[1];
      req.user = { id: `owner:${owner.kid}`, username: owner.username, role: 'owner' };
      return next();
    }
    if (!MEMBER_ROLES.includes(payload.role)) {
      return res.status(401).json({ message: 'Session is not valid. Sign in again.' });
    }
    const member = await findMemberForSession(payload.sub, payload.sv);
    if (!member) {
      return res.status(401).json({ message: 'Your session is no longer valid. Sign in again.' });
    }
    req.token = match[1];
    req.user = { id: member.id, username: member.username, role: member.role };
    return next();
  } catch (err) {
    return res.status(err.status || 503).json({ message: err.message || 'Database is not connected.' });
  }
}

export function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ message: 'Owner permission is required for this action.' });
  }
  return next();
}

export function requireReviewer(req, res, next) {
  if (!req.user || !['owner', 'moderator'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Owner or moderator permission is required for this action.' });
  }
  return next();
}
