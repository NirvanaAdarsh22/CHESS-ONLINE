import { getIO } from './index.js';
import { gameRoom, userRoom } from './events.js';

// Emit helpers for services that don't hold a socket (game engine, clocks, matchmaking).

// Everyone in the game room: both players (all tabs) and spectators.
export const toGame = (gameId, event, data) => getIO().to(gameRoom(gameId)).emit(event, data);

// Every connected tab of one user, e.g. match:found.
export const toUser = (userId, event, data) => getIO().to(userRoom(userId)).emit(event, data);
