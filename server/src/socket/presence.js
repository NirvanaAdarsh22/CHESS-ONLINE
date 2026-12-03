import { EVENTS } from './events.js';
import { ROLES, isConnected } from './gameRooms.js';
import { getLiveGame, STATUS } from './liveGames.js';
import { toGame } from './broadcast.js';

// Player connection tracking for a game room. Called by the game handlers after a socket
// joins or leaves. Only the transitions matter: first tab in -> connected, last tab out ->
// disconnected. Other tabs of the same player do not trigger anything.
//
// opponent:status { gameId, colour, connected, since, claimableAt? } goes to the whole room.
// The clock keeps running while a player is away (nothing here touches it).

const isPlayer = (role) => role === ROLES.WHITE || role === ROLES.BLACK;

function announce(room, colour, connected, since) {
  const game = getLiveGame(room.gameId);
  if (!game || game.status !== STATUS.ACTIVE) return;
  const payload = { gameId: room.gameId, colour, connected, since };
  if (!connected) payload.claimableAt = since + game.reconnectGraceMs;
  toGame(room.gameId, EVENTS.OPPONENT_STATUS, payload);
}

// After addSocket(). wasConnected: whether this player already had a tab in the room.
export function playerJoined(room, role, wasConnected) {
  if (!isPlayer(role) || wasConnected) return;
  room.away[role] = null;
  announce(room, role, true, Date.now());
}

// After removeSocket().
export function playerLeft(room, role) {
  if (!isPlayer(role) || isConnected(room, role)) return;
  const since = Date.now();
  room.away[role] = since;
  announce(room, role, false, since);
}

// Snapshot for join acks / game state: { w: { connected, since }, b: ... }.
export function presenceOf(room) {
  const one = (colour) => ({ connected: isConnected(room, colour), since: room.away[colour] });
  return { w: one(ROLES.WHITE), b: one(ROLES.BLACK) };
}
