import { Server } from 'socket.io';
import { env } from '../config/env.js';

export function initSocket(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: env.CLIENT_URL, credentials: true },
  });

  io.on('connection', (socket) => {
    console.log(`[socket] connected ${socket.id}`);

    // Connectivity check only. Game/matchmaking handlers are registered here by their owners.
    socket.on('ping:test', (cb) => {
      if (typeof cb === 'function') cb({ pong: true, at: Date.now() });
    });

    socket.on('disconnect', (reason) => {
      console.log(`[socket] disconnected ${socket.id} (${reason})`);
    });
  });

  return io;
}
