import { EVENTS, ERROR_CODES } from './events.js';

// Error a handler can throw to send a specific code to the client.
export class SocketError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/**
 * Register a socket event handler with consistent validation and error handling.
 *
 * handler(payload, socket) may be sync or async. Its return value is sent to the
 * client's ack callback as { success: true, data }. A thrown error is sent as
 * { success: false, error: { code, message } } via the ack, or emitted on `errorEvent`
 * when the client didn't pass an ack. Errors never crash the server or leak stack traces.
 */
export function onEvent(socket, event, handler, { errorEvent = EVENTS.SOCKET_ERROR } = {}) {
  socket.on(event, async (...args) => {
    const ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const payload = args[0] ?? {};

    try {
      if (typeof payload !== 'object' || Array.isArray(payload)) {
        throw new SocketError(ERROR_CODES.BAD_REQUEST, 'Payload must be an object');
      }
      const data = await handler(payload, socket);
      if (ack) ack({ success: true, data: data ?? null });
    } catch (err) {
      const known = err instanceof SocketError;
      if (!known) console.error(`[socket] ${event} failed:`, err);
      const error = {
        code: known ? err.code : ERROR_CODES.INTERNAL,
        message: known ? err.message : 'Internal server error',
      };
      if (ack) ack({ success: false, error });
      else socket.emit(errorEvent, { event, ...error });
    }
  });
}
