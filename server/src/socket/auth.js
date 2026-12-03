import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { ERROR_CODES } from './events.js';
import { SocketError } from './utils.js';

// Token contract (must match whatever issues JWTs on /auth/login):
//   payload: { sub: <userId>, role: 'PLAYER' | 'ADMIN', username? }   (`id` accepted instead of `sub`)
//   client:  io({ auth: { token } })   or header  Authorization: Bearer <token>

function readToken(handshake) {
  if (typeof handshake.auth?.token === 'string' && handshake.auth.token) return handshake.auth.token;
  const header = handshake.headers?.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

function rejectHandshake(next, message, code = ERROR_CODES.UNAUTHORIZED) {
  const err = new Error(message);
  err.data = { code, message };
  next(err);
}

/**
 * io.use() middleware. Valid token -> authenticated user on socket.data.
 * No token -> guest (spectators may watch without an account).
 * Invalid/expired token or banned account -> connection refused.
 */
export async function socketAuth(socket, next) {
  const token = readToken(socket.handshake);

  socket.data.userId = null;
  socket.data.role = null;
  socket.data.username = null;

  if (!token) return next();

  try {
    const payload = jwt.verify(token, env.JWT_SECRET);
    const userId = payload.sub ?? payload.id;
    if (!userId) return rejectHandshake(next, 'Token has no user id');

    let role = payload.role ?? 'PLAYER';
    let username = payload.username ?? null;

    const UserModel = mongoose.models.User;
    if (UserModel && mongoose.connection.readyState === 1 && mongoose.isValidObjectId(userId)) {
      const user = await UserModel.findById(userId, 'isBanned role username').lean();
      if (user?.isBanned) {
        return rejectHandshake(next, 'Account has been banned', ERROR_CODES.FORBIDDEN);
      }
      if (user) {
        role = user.role ?? role;
        username = user.username ?? username;
      }
    }

    socket.data.userId = String(userId);
    socket.data.role = role;
    socket.data.username = username;
    return next();
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token';
    return rejectHandshake(next, message);
  }
}

// Handler-level authorization. Throw inside onEvent() handlers; the wrapper turns these into error acks.
export function requireUser(socket) {
  if (!socket.data.userId) throw new SocketError(ERROR_CODES.UNAUTHORIZED, 'Login required');
  return socket.data.userId;
}

export function requireRole(socket, role) {
  requireUser(socket);
  if (socket.data.role !== role) throw new SocketError(ERROR_CODES.FORBIDDEN, 'Not allowed');
}
