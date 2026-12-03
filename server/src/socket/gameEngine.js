import { ERROR_CODES } from './events.js';
import { SocketError } from './utils.js';

// Pluggable game-action interface. Socket handlers validate input and permissions, then call
// these functions; the implementation decides the outcome (move legality, clocks, game end).
//
// Every action receives a context: { gameId, userId, colour: 'w' | 'b', socketId, ...actionFields }
//   move(ctx)       ctx also has { uci, promotion, moveNo }
//   resign(ctx) | offerDraw(ctx) | acceptDraw(ctx) | abort(ctx) | claimWin(ctx)
// Return value is sent to the caller's ack as `data`; throw SocketError to reject.
// Broadcasting to the room (game:moved, game:over, ...) is done by the implementation via ./broadcast.js.

const notImplemented = (name) => () => {
  throw new SocketError(ERROR_CODES.NOT_IMPLEMENTED, `${name} is not available yet`);
};

const defaults = {
  move: notImplemented('move'),
  resign: notImplemented('resign'),
  offerDraw: notImplemented('offerDraw'),
  acceptDraw: notImplemented('acceptDraw'),
  abort: notImplemented('abort'),
  claimWin: notImplemented('claimWin'),
};

let engine = { ...defaults };

// Register one or more action implementations, e.g. setGameEngine({ move, resign }).
export function setGameEngine(impl) {
  for (const [name, fn] of Object.entries(impl)) {
    if (!(name in defaults)) throw new Error(`Unknown game action: ${name}`);
    if (typeof fn !== 'function') throw new Error(`Game action ${name} must be a function`);
  }
  engine = { ...engine, ...impl };
}

export const getGameEngine = () => engine;

// Restore defaults (used by tests).
export const resetGameEngine = () => {
  engine = { ...defaults };
};
