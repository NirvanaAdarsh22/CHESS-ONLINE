import { Server } from 'socket.io';
import { env } from '../config/env.js';
import { EVENTS, userRoom } from './events.js';
import { socketAuth } from './auth.js';
import { registerGameHandlers } from './game.handlers.js';
import { registerQueueHandlers } from './queue.handlers.js';
import { registerChatHandlers } from './chat.handlers.js';
import { setGameEngine } from './gameEngine.js';
import { applyMove, resign, offerDraw, acceptDraw, abort, claimWin } from './liveGames.js';

let io = null;

// Connectivity check used by the client status page (client/src/App.jsx reads `res.pong`,
// so this keeps its original raw ack shape). Feature events use onEvent() from ./utils.js.
function registerSystemHandlers(socket) {
  socket.on(EVENTS.PING_TEST, (cb) => {
    if (typeof cb === 'function') cb({ pong: true, at: Date.now() });
  });
}

// Feature handler modules: each is (socket, io) => void and registers its own events.
// Owners add one import + one entry here (e.g. game handlers, queue handlers).
const handlerModules = [registerSystemHandlers, registerGameHandlers, registerQueueHandlers, registerChatHandlers];

export function initSocket(httpServer) {
  if (io) return io;

  io = new Server(httpServer, {
    cors: { origin: env.CLIENT_URL, credentials: true },
    maxHttpBufferSize: 1e5, // 100 KB; game payloads are tiny
  });

  io.use(socketAuth);
  // Server-authoritative game actions (socket/liveGames.js)
  setGameEngine({ move: applyMove, resign, offerDraw, acceptDraw, abort, claimWin });

  io.on('connection', (socket) => {
    const { userId } = socket.data;
    if (userId) socket.join(userRoom(userId));
    console.log(`[socket] connected ${socket.id} (${userId ? `user ${userId}` : 'guest'})`);

    for (const register of handlerModules) register(socket, io);

    socket.on('disconnect', (reason) => {
      console.log(`[socket] disconnected ${socket.id} (${reason})`);
    });
  });

  return io;
}

// Access the io instance from services (e.g. clocks emitting game:over).
export function getIO() {
  if (!io) throw new Error('Socket.io not initialized; call initSocket first');
  return io;
}
