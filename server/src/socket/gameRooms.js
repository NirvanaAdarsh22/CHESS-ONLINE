// In-memory registry of live game rooms (realtime-owned).
//
// Interface for Game Logic: after a game document is created (matchmaking, challenge),
// call createGameRoom({ gameId, white, black }) so players and spectators can join it.
// Persistent game data stays in the Game model; this only tracks who is in the room.

const rooms = new Map(); // gameId -> room

export const ROLES = { WHITE: 'w', BLACK: 'b', SPECTATOR: 'spectator' };

export function createGameRoom({ gameId, white, black }) {
  const id = String(gameId);
  if (!rooms.has(id)) {
    rooms.set(id, {
      gameId: id,
      white: white == null ? null : String(white),
      black: black == null ? null : String(black),
      sockets: new Map(), // socketId -> { userId, role }
      away: { w: null, b: null }, // when a player's last socket left (null = connected / never joined)
      createdAt: Date.now(),
    });
  }
  return rooms.get(id);
}

export const getGameRoom = (gameId) => rooms.get(String(gameId)) ?? null;
export const removeGameRoom = (gameId) => rooms.delete(String(gameId));

export function roleOf(room, userId) {
  if (userId && userId === room.white) return ROLES.WHITE;
  if (userId && userId === room.black) return ROLES.BLACK;
  return ROLES.SPECTATOR;
}

export function addSocket(room, socketId, userId) {
  const role = roleOf(room, userId);
  room.sockets.set(socketId, { userId: userId ?? null, role });
  return role;
}

export const removeSocket = (room, socketId) => room.sockets.delete(socketId);

// Connected socket ids for a role (players can have several tabs).
export const connectedSockets = (room, role) =>
  [...room.sockets].filter(([, s]) => s.role === role).map(([id]) => id);

export const viewerCount = (room) => connectedSockets(room, ROLES.SPECTATOR).length;

// A player counts as connected while at least one of their tabs is in the room.
export const isConnected = (room, colour) => connectedSockets(room, colour).length > 0;
