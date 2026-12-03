import { io } from 'socket.io-client';

// Same-origin (Vite proxy) in development; VITE_SERVER_URL in production (e.g. Vercel -> Render/Railway).
const SOCKET_ORIGIN =
  import.meta.env.PROD && import.meta.env.VITE_SERVER_URL
    ? import.meta.env.VITE_SERVER_URL.replace(/\/+$/, '')
    : undefined;

export const socket = SOCKET_ORIGIN
  ? io(SOCKET_ORIGIN, { autoConnect: false })
  : io({ autoConnect: false });

export function connectSocketWithAuth() {
  const token = localStorage.getItem('token');
  socket.auth = token ? { token } : {};
  if (!socket.connected) {
    socket.connect();
  }
}

export function reconnectSocketWithAuth() {
  const token = localStorage.getItem('token');
  socket.auth = token ? { token } : {};
  if (socket.connected) {
    socket.disconnect();
  }
  socket.connect();
}

export function emitWithAck(event, payload = {}, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!socket.connected) {
      resolve({
        success: false,
        error: { code: 'DISCONNECTED', message: 'Not connected to realtime server' },
      });
      return;
    }

    socket.timeout(timeoutMs).emit(event, payload, (err, response) => {
      if (err) {
        resolve({
          success: false,
          error: { code: 'TIMEOUT', message: 'Server did not acknowledge in time' },
        });
        return;
      }
      resolve(
        response ?? {
          success: false,
          error: { code: 'INTERNAL', message: 'Empty response from server' },
        },
      );
    });
  });
}
