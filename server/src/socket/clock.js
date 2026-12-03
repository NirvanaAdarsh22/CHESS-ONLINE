// Server-authoritative chess clock (pure functions; no timers, no I/O). All times are server ms.
//
// clock = { baseMs, incMs, wMs, bMs, running: 'w' | 'b' | null, lastMoveAt: number | null }
// `wMs`/`bMs` are the time left at `lastMoveAt`; the running side's live time is ms - (now - lastMoveAt).

const other = (colour) => (colour === 'w' ? 'b' : 'w');
const key = (colour) => `${colour}Ms`;

export function createClock({ baseMs, incMs = 0 }) {
  if (!Number.isInteger(baseMs) || baseMs <= 0) throw new Error('timeControl.baseMs must be a positive integer');
  if (!Number.isInteger(incMs) || incMs < 0) throw new Error('timeControl.incMs must be a non-negative integer');
  return { baseMs, incMs, wMs: baseMs, bMs: baseMs, running: null, lastMoveAt: null };
}

// Live remaining time for a side (never negative).
export function remaining(clock, colour, now) {
  const left = clock[key(colour)];
  if (clock.running !== colour) return Math.max(0, left);
  return Math.max(0, left - (now - clock.lastMoveAt));
}

// Snapshot for clients: { w, b } in ms, valid at `now` (sent as serverTs).
export const clockSnapshot = (clock, now) => ({ w: remaining(clock, 'w', now), b: remaining(clock, 'b', now) });

// Has the side whose clock is running run out of time?
export const flagged = (clock, now) => clock.running !== null && remaining(clock, clock.running, now) <= 0;

// Ms until the running side flags (null when no clock is running).
export const msUntilFlag = (clock, now) => (clock.running ? remaining(clock, clock.running, now) : null);

/**
 * Apply a completed move by `mover` at server time `now`.
 * Caller must check flagged() first. First move of the game (no clock running yet) costs
 * no time and earns no increment; it starts the opponent's clock.
 */
export function pressClock(clock, mover, now) {
  if (clock.running === mover) {
    clock[key(mover)] = clock[key(mover)] - (now - clock.lastMoveAt) + clock.incMs;
  }
  clock.running = other(mover);
  clock.lastMoveAt = now;
}

// Freeze the clock (game over): store live values and stop running.
export function stopClock(clock, now) {
  if (clock.running) clock[key(clock.running)] = remaining(clock, clock.running, now);
  clock.running = null;
  clock.lastMoveAt = now;
}
