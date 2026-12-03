import { EVENTS, ERROR_CODES, gameRoom } from './events.js';
import { onEvent, SocketError } from './utils.js';
import { getGameRoom, addSocket, removeSocket, viewerCount } from './gameRooms.js';

const GAME_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function parseGameId(payload) {
  const { gameId } = payload;
  if (typeof gameId !== 'string' || !GAME_ID_RE.test(gameId)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid gameId');
  }
  return gameId;
}

function leave(socket, gameId) {
  const room = getGameRoom(gameId);
  if (room) removeSocket(room, socket.id);
  socket.leave(gameRoom(gameId));
  socket.data.gameIds.delete(gameId);
}

export function registerGameHandlers(socket) {
  socket.data.gameIds = new Set();
  const gameOpts = { errorEvent: EVENTS.GAME_ERROR };

  // Players and spectators join the same room; role decides what they may do later.
  onEvent(
    socket,
    EVENTS.GAME_JOIN,
    (payload) => {
      const gameId = parseGameId(payload);
      const room = getGameRoom(gameId);
      if (!room) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');

      const role = addSocket(room, socket.id, socket.data.userId);
      socket.join(gameRoom(gameId));
      socket.data.gameIds.add(gameId);

      return { gameId, role, players: { w: room.white, b: room.black }, viewers: viewerCount(room) };
    },
    gameOpts,
  );

  onEvent(
    socket,
    EVENTS.GAME_LEAVE,
    (payload) => {
      const gameId = parseGameId(payload);
      leave(socket, gameId);
      return { gameId };
    },
    gameOpts,
  );

  socket.on('disconnect', () => {
    for (const gameId of [...socket.data.gameIds]) leave(socket, gameId);
  });
}
