import { EVENTS, ERROR_CODES } from './events.js';

// Error a handler can throw to send a specific code to the client.
export class SocketError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/**
 * Per-socket token bucket: up to `limit` events, refilled at `limit` per `windowMs`.
 * Returns false when the socket is over the limit for `key`.
 */
export function takeToken(socket, key, { limit, windowMs }) {
  const buckets = (socket.data.rateBuckets ??= new Map());
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: limit, at: now };
  b.tokens = Math.min(limit, b.tokens + ((now - b.at) * limit) / windowMs);
  b.at = now;
  buckets.set(key, b);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

/**
 * Register a socket event handler with consistent validation and error handling.
 *
 * handler(payload, socket) may be sync or async. Its return value is sent to the
 * client's ack callback as { success: true, data }. A thrown error is sent as
 * { success: false, error: { code, message } } via the ack, or emitted on `errorEvent`
 * when the client didn't pass an ack. Errors never crash the server or leak stack traces.
 *
 * rateLimit: { limit, windowMs, key? } rejects excess events with RATE_LIMITED before the handler
 * runs (SPEC: 10 moves/s, 2 chat/s per connection). `key` lets several events share one budget.
 */
export function onEvent(socket, event, handler, { errorEvent = EVENTS.SOCKET_ERROR, rateLimit = null } = {}) {
  socket.on(event, async (...args) => {
    const ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const payload = args[0] ?? {};

    try {
      if (rateLimit && !takeToken(socket, rateLimit.key ?? event, rateLimit)) {
        throw new SocketError(ERROR_CODES.RATE_LIMITED, 'Too many requests, slow down');
      }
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
