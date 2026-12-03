import mongoose from 'mongoose';
import Chat from '../models/Chat.js';
import { EVENTS, ERROR_CODES, gameRoom } from './events.js';
import { onEvent, SocketError } from './utils.js';
import { requireUser } from './auth.js';
import { getGameRoom, roleOf, ROLES } from './gameRooms.js';
import { getIO } from './index.js';

const GAME_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CHAT_RATE_LIMIT = { limit: 2, windowMs: 1000 }; // SPEC: 2 messages/s
const PROFANITY_RE = /\b(fuck|shit|bitch|asshole|bastard|slut|whore)\b/gi;

function sanitizeChatText(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || trimmed.length > 300) {
    throw new SocketError(
      ERROR_CODES.BAD_REQUEST,
      'Chat message must be between 1 and 300 characters.'
    );
  }
  const escaped = trimmed
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return escaped.replace(PROFANITY_RE, (m) => '*'.repeat(m.length));
}

export function registerChatHandlers(socket) {
  onEvent(
    socket,
    'chat:history',
    async (payload) => {
      const gameId = payload?.gameId;
      if (typeof gameId !== 'string' || !GAME_ID_RE.test(gameId)) {
        throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid gameId');
      }
      if (mongoose.connection.readyState !== 1 || !mongoose.isValidObjectId(gameId)) {
        return { gameId, messages: [] };
      }
      const chat = await Chat.findOne({ gameId }).lean();
      return {
        gameId,
        messages: (chat?.messages ?? []).map((m) => ({
          userId: m.userId?.toString(),
          username: m.username ?? 'Player',
          text: m.text,
          at: m.at,
        })),
      };
    },
    { rateLimit: { limit: 5, windowMs: 1000 } }
  );

  onEvent(
    socket,
    EVENTS.CHAT_MESSAGE,
    async (payload) => {
      const userId = requireUser(socket);
      const gameId = payload?.gameId;
      if (typeof gameId !== 'string' || !GAME_ID_RE.test(gameId)) {
        throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid gameId');
      }

      const room = getGameRoom(gameId);
      if (!room) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');

      const role = roleOf(room, userId);
      if (role === ROLES.SPECTATOR) {
        throw new SocketError(ERROR_CODES.FORBIDDEN, 'Spectators cannot chat.');
      }

      const cleanText = sanitizeChatText(payload?.text);
      const entry = {
        userId,
        username: socket.data.username ?? (role === 'w' ? 'White' : 'Black'),
        text: cleanText,
        at: new Date().toISOString(),
      };

      if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(gameId) && mongoose.isValidObjectId(userId)) {
        await Chat.updateOne(
          { gameId },
          {
            $push: {
              messages: {
                $each: [{ userId, username: entry.username, text: cleanText, at: new Date(entry.at) }],
                $slice: -200,
              },
            },
          },
          { upsert: true }
        ).catch(() => {});
      }

      getIO().to(gameRoom(gameId)).emit(EVENTS.CHAT_MESSAGE, { gameId, ...entry });
      return entry;
    },
    { rateLimit: CHAT_RATE_LIMIT }
  );
}
