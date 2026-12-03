// Socket.io event contract (SPEC.md section 5). Use these constants instead of string literals
// so client/server and all feature handlers agree on names.

export const EVENTS = {
  // System
  PING_TEST: 'ping:test',
  SOCKET_ERROR: 'socket:error',

  // Matchmaking (socket layer in queue.handlers.js; queue rules in Game Logic's matchmaking.service)
  QUEUE_JOIN: 'queue:join',
  QUEUE_LEAVE: 'queue:leave',
  MATCH_FOUND: 'match:found',
  QUEUE_AI_OFFER: 'queue:ai-offer', // S->C { waitMs, timeControl }: alone for 60 s, offer "Play AI instead"

  // Game (handlers owned by Realtime)
  GAME_JOIN: 'game:join',
  GAME_LEAVE: 'game:leave',
  GAME_STATE: 'game:state', // S->C full snapshot, sent to the joining/syncing socket only
  GAME_SYNC: 'game:sync', // C->S { gameId }: re-request game:state (e.g. after missing an event)
  GAME_MOVE: 'game:move',
  GAME_MOVED: 'game:moved',
  GAME_ERROR: 'game:error',
  GAME_RESIGN: 'game:resign',
  GAME_DRAW_OFFER: 'game:draw-offer',
  GAME_DRAW_ACCEPT: 'game:draw-accept',
  GAME_DRAW_OFFERED: 'game:draw-offered', // S->C { gameId, by, serverTs }
  GAME_ABORT: 'game:abort',
  GAME_CLAIM_WIN: 'game:claim-win', // C->S { gameId }: opponent away longer than the grace period
  GAME_OVER: 'game:over',
  OPPONENT_STATUS: 'opponent:status',

  // Chat
  CHAT_MESSAGE: 'chat:message',
};

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  ILLEGAL_MOVE: 'ILLEGAL_MOVE',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  GAME_OVER: 'GAME_OVER',
  STALE_MOVE: 'STALE_MOVE',
  PROMOTION_REQUIRED: 'PROMOTION_REQUIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  INTERNAL: 'INTERNAL',
};

// Room name for a game; players and spectators of a game share it.
export const gameRoom = (gameId) => `game:${gameId}`;

// Personal room joined by every authenticated socket of a user (all tabs), e.g. for match:found.
export const userRoom = (userId) => `user:${userId}`;
