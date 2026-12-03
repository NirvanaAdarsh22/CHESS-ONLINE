import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import User, { toPublicUser } from '../models/User.js';

function sendAuthError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

/**
 * Verifies Authorization: Bearer <token>, checks that the user still exists
 * and is not banned, and attaches req.user (sanitized) and req.auth.
 */
export async function requireAuth(req, res, next) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return sendAuthError(res, 401, 'UNAUTHORIZED', 'Authentication token is required.');
  }

  const token = header.slice(7).trim();
  if (!token) {
    return sendAuthError(res, 401, 'UNAUTHORIZED', 'Authentication token is required.');
  }

  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET);
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid authentication token.';
    return sendAuthError(res, 401, 'UNAUTHORIZED', message);
  }

  const userId = payload?.sub ?? payload?.id;
  if (!userId) {
    return sendAuthError(res, 401, 'UNAUTHORIZED', 'Invalid token subject.');
  }

  try {
    const user = await User.findById(userId);
    if (!user) {
      return sendAuthError(res, 401, 'UNAUTHORIZED', 'User account not found.');
    }
    if (user.isBanned) {
      return sendAuthError(res, 403, 'ACCOUNT_BANNED', 'Account has been banned.');
    }

    req.user = toPublicUser(user);
    req.auth = { id: user._id.toString(), role: user.role, username: user.username };
    return next();
  } catch {
    return sendAuthError(res, 500, 'INTERNAL_ERROR', 'Unable to verify authentication.');
  }
}

export function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      return sendAuthError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
    }
    if (req.user.role !== role) {
      return sendAuthError(res, 403, 'FORBIDDEN', 'Insufficient permissions.');
    }
    return next();
  };
}
