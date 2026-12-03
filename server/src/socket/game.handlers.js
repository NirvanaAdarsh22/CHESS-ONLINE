import { EVENTS, ERROR_CODES, gameRoom } from './events.js';
import { onEvent, SocketError } from './utils.js';
import { getGameRoom, addSocket, removeSocket, viewerCount, roleOf, isConnected, ROLES } from './gameRooms.js';
import { playerJoined, playerLeft, presenceOf } from './presence.js';
import { requireUser } from './auth.js';
import { getGameEngine } from './gameEngine.js';
import { getGameState } from './liveGames.js';
import { withGameLock } from './gameLock.js';

const GAME_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const PROMOTIONS = new Set(['q', 'r', 'b', 'n']);

// Abuse limits per connection (read at call time, so they can be tuned in one place).
//  rate: SPEC 10 moves/s; every other game event gets the same budget, counted per event.
//  maxGamesPerSocket: a tab needs a handful of games at most (own game + a few spectated).
export const LIMITS = { rate: { limit: 10, windowMs: 1000 }, maxGamesPerSocket: 10 };

// Optional async loader for games this process doesn't have in memory (e.g. after a restart):
// (gameId) => Promise<void>, expected to restore the live game if it is still active. Installed
// by gameLogicBridge.js; concurrent requests for the same game share one load.
let gameLoader = null;
const loading = new Map();
export function setGameLoader(fn) {
  if (fn !== null && typeof fn !== 'function') throw new Error('Game loader must be a function');
  gameLoader = fn;
}

async function findRoom(gameId) {
  const room = getGameRoom(gameId);
  if (room || !gameLoader) return room;
  if (!loading.has(gameId)) {
    const p = Promise.resolve()
      .then(() => gameLoader(gameId))
      .catch((err) => console.error(`[game] could not load ${gameId}:`, err.message))
      .finally(() => loading.delete(gameId));
    loading.set(gameId, p);
  }
  await loading.get(gameId);
  return getGameRoom(gameId);
}

function parseGameId(payload) {
  const { gameId } = payload;
  if (typeof gameId !== 'string' || !GAME_ID_RE.test(gameId)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid gameId');
  }
  return gameId;
}

function parseMove(payload) {
  const { uci, promotion, moveNo } = payload;
  if (typeof uci !== 'string' || !UCI_RE.test(uci)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid move (expected UCI like "e2e4")');
  }
  if (promotion !== undefined && !PROMOTIONS.has(promotion)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid promotion piece');
  }
  if (!Number.isInteger(moveNo) || moveNo < 0) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Invalid moveNo');
  }
  // A promotion letter may come in the uci itself ("e7e8q") or separately, but not conflicting.
  const inUci = uci[4];
  if (inUci && promotion !== undefined && inUci !== promotion) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Conflicting promotion piece');
  }
  return { uci: uci.slice(0, 4), promotion: promotion ?? inUci, moveNo };
}

// Common guard for in-game actions: logged-in player of an existing game.
// Turn order, game status and legality are decided by the game engine, not here.
function playerContext(socket, payload) {
  const gameId = parseGameId(payload);
  const userId = requireUser(socket);
  const room = getGameRoom(gameId);
  if (!room) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');
  const colour = roleOf(room, userId);
  if (colour === ROLES.SPECTATOR) {
    throw new SocketError(ERROR_CODES.FORBIDDEN, 'Only players can do that');
  }
  // The acting socket must be in the room: it then receives the resulting broadcasts, and
  // presence (opponent:status / claim-win) reflects who is actually playing.
  if (!socket.data.gameIds.has(gameId)) {
    throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Join the game first');
  }
  return { gameId, userId, colour, socketId: socket.id };
}

// Client event -> engine action, with optional extra payload parsing.
const ACTIONS = [
  [EVENTS.GAME_MOVE, 'move', parseMove],
  [EVENTS.GAME_RESIGN, 'resign'],
  [EVENTS.GAME_DRAW_OFFER, 'offerDraw'],
  [EVENTS.GAME_DRAW_ACCEPT, 'acceptDraw'],
  [EVENTS.GAME_ABORT, 'abort'],
  [EVENTS.GAME_CLAIM_WIN, 'claimWin'],
];

// Full snapshot for one socket: room info (role, players, presence, viewers) + live game state.
// Everything a refreshed or reconnected client needs to redraw the board, clocks and status.
function snapshotFor(room, socket) {
  return {
    ...getGameState(room.gameId),
    gameId: room.gameId,
    role: roleOf(room, socket.data.userId),
    players: { w: room.white, b: room.black },
    viewers: viewerCount(room),
    presence: presenceOf(room),
  };
}

function leave(socket, gameId) {
  const room = getGameRoom(gameId);
  if (room) {
    const role = room.sockets.get(socket.id)?.role;
    removeSocket(room, socket.id);
    if (role) playerLeft(room, role);
  }
  socket.leave(gameRoom(gameId));
  socket.data.gameIds.delete(gameId);
}

export function registerGameHandlers(socket) {
  socket.data.gameIds = new Set();
  const gameOpts = { errorEvent: EVENTS.GAME_ERROR, rateLimit: LIMITS.rate };

  // Players and spectators join the same room; role decides what they may do later.
  onEvent(
    socket,
    EVENTS.GAME_JOIN,
    async (payload) => {
      const gameId = parseGameId(payload);
      const room = await findRoom(gameId);
      if (!room) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');
      // Disconnected while the game was loading: don't leave a ghost "connected" player behind.
      if (socket.disconnected) return null;

      const alreadyInRoom = room.sockets.has(socket.id);
      if (!alreadyInRoom && !socket.data.gameIds.has(gameId)) {
        // Forget games that were cleaned up since this socket joined them.
        for (const id of socket.data.gameIds) if (!getGameRoom(id)) socket.data.gameIds.delete(id);
        if (socket.data.gameIds.size >= LIMITS.maxGamesPerSocket) {
          throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Too many games open on this connection');
        }
      }
      const wasConnected = isConnected(room, roleOf(room, socket.data.userId));
      const role = addSocket(room, socket.id, socket.data.userId);
      socket.join(gameRoom(gameId));
      socket.data.gameIds.add(gameId);
      if (!alreadyInRoom) playerJoined(room, role, wasConnected);

      const state = snapshotFor(room, socket);
      socket.emit(EVENTS.GAME_STATE, state);
      return state;
    },
    gameOpts,
  );

  // Resync without re-joining, e.g. when a client sees a moveNo gap.
  onEvent(
    socket,
    EVENTS.GAME_SYNC,
    async (payload) => {
      const gameId = parseGameId(payload);
      const room = await findRoom(gameId);
      if (!room) throw new SocketError(ERROR_CODES.NOT_FOUND, 'Game not found');
      const state = snapshotFor(room, socket);
      socket.emit(EVENTS.GAME_STATE, state);
      return state;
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

  for (const [event, action, parseExtra] of ACTIONS) {
    onEvent(
      socket,
      event,
      (payload) => {
        const ctx = playerContext(socket, payload);
        const extra = parseExtra ? parseExtra(payload) : {};
        // One action at a time per game; validation above needs no lock.
        return withGameLock(ctx.gameId, () => getGameEngine()[action]({ ...ctx, ...extra }));
      },
      gameOpts,
    );
  }

  socket.on('disconnect', () => {
    for (const gameId of [...socket.data.gameIds]) leave(socket, gameId);
  });
}
