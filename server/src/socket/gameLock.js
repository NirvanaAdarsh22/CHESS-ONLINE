// Per-game async queue (SPEC: moves for one game are processed sequentially).
//
// withGameLock(gameId, task) runs `task` after every earlier task for the same game has finished,
// and returns its result. Different games run independently. A failing task does not block the
// queue. Socket actions and clock/abort timers all go through this, so nothing can interleave with
// a move that is waiting on I/O (e.g. saving to MongoDB).
//
// Limitation: in-memory, so it only serialises within one server process. Running several
// instances would need a shared lock (e.g. Redis) or sticky routing of each game to one instance.

const tails = new Map(); // gameId -> promise that settles when the queue is idle

export function withGameLock(gameId, task) {
  const key = String(gameId);
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(() => task());
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

// Number of games with queued or running tasks (for tests/diagnostics).
export const activeLockCount = () => tails.size;
