import engineJsUrl from 'stockfish/bin/stockfish-19-lite-single.js?url';
import engineWasmUrl from 'stockfish/bin/stockfish-19-lite-single.wasm?url';

/**
 * Stockfish UCI Web Worker.
 *
 * Runs Stockfish WASM off the browser main thread and exposes a structured
 * request/response + streaming-info message protocol so Play vs AI,
 * multi-level AI, Game Review, and AI Coach features can share one engine.
 */

let engine = null;
let initialized = false;
let initPromise = null;
let activeSearch = null;
let pendingReadyWaiters = [];
let pendingUciWaiters = [];
let commandQueue = Promise.resolve();

const DEFAULT_UCI_OPTIONS = {
  skillLevel: 20,
  limitStrength: false,
  multiPv: 1,
};
let appliedOptions = { ...DEFAULT_UCI_OPTIONS };

function resolveAssetUrl(assetPath) {
  return new URL(assetPath, self.location.href).href;
}

function postStatus(status, extra = {}) {
  self.postMessage({ type: 'status', status, ...extra });
}

function postError(requestId, code, message) {
  self.postMessage({
    type: 'error',
    requestId: requestId ?? null,
    error: { code, message },
  });
}

/**
 * Lightweight structural FEN validation so malformed FENs fail fast
 * instead of triggering an unrecoverable WASM abort in Stockfish.
 */
function validateFen(fen) {
  if (typeof fen !== 'string') {
    return 'FEN must be a non-empty string.';
  }
  const parts = fen.trim().split(/\s+/);
  if (parts.length !== 6) {
    return 'FEN must have 6 space-separated fields.';
  }
  const [board, turn, castling, ep, halfmove, fullmove] = parts;
  const ranks = board.split('/');
  if (ranks.length !== 8) {
    return 'FEN board must contain 8 ranks separated by "/".';
  }
  let whiteKings = 0;
  let blackKings = 0;
  for (const rank of ranks) {
    let files = 0;
    for (const ch of rank) {
      if (ch >= '1' && ch <= '8') {
        files += Number(ch);
      } else if ('pnbrqkPNBRQK'.includes(ch)) {
        files += 1;
        if (ch === 'K') whiteKings += 1;
        if (ch === 'k') blackKings += 1;
      } else {
        return `Invalid FEN piece character "${ch}".`;
      }
    }
    if (files !== 8) {
      return 'Each FEN rank must total 8 files.';
    }
  }
  if (whiteKings !== 1 || blackKings !== 1) {
    return 'FEN must contain exactly one white king and one black king.';
  }
  if (turn !== 'w' && turn !== 'b') {
    return 'FEN active color must be "w" or "b".';
  }
  if (castling !== '-' && !/^(?=.*[KQkq])K?Q?k?q?$/.test(castling)) {
    return 'FEN castling availability is invalid.';
  }
  if (ep !== '-' && !/^[a-h][36]$/.test(ep)) {
    return 'FEN en passant square is invalid.';
  }
  if (!/^\d+$/.test(halfmove) || !/^[1-9]\d*$/.test(fullmove)) {
    return 'FEN move clocks must be valid integers.';
  }
  return null;
}

/**
 * Parse a UCI `info ...` line into structured evaluation data
 * (score is reported from the side-to-move's perspective per UCI spec).
 */
function parseInfoLine(line) {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== 'info') return null;

  const info = { raw: line };
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === 'depth' && tokens[i + 1]) {
      info.depth = Number(tokens[++i]);
    } else if (token === 'seldepth' && tokens[i + 1]) {
      info.seldepth = Number(tokens[++i]);
    } else if (token === 'multipv' && tokens[i + 1]) {
      info.multipv = Number(tokens[++i]);
    } else if (token === 'nodes' && tokens[i + 1]) {
      info.nodes = Number(tokens[++i]);
    } else if (token === 'nps' && tokens[i + 1]) {
      info.nps = Number(tokens[++i]);
    } else if (token === 'time' && tokens[i + 1]) {
      info.timeMs = Number(tokens[++i]);
    } else if (token === 'score' && tokens[i + 2]) {
      const kind = tokens[++i];
      const val = Number(tokens[++i]);
      if ((kind === 'cp' || kind === 'mate') && !Number.isNaN(val)) {
        info.score = { type: kind, value: val };
      }
      if (tokens[i + 1] === 'lowerbound' || tokens[i + 1] === 'upperbound') {
        info.scoreBound = tokens[++i];
      }
    } else if (token === 'pv') {
      info.pv = tokens.slice(i + 1);
      break;
    }
  }

  return info;
}

function sendUci(command) {
  if (!engine) {
    throw new Error('Stockfish engine is not initialized.');
  }
  engine.postMessage(command);
}

function waitForUciOk() {
  return new Promise((resolve, reject) => {
    pendingUciWaiters.push({ resolve, reject });
    sendUci('uci');
  });
}

function waitForReady() {
  return new Promise((resolve, reject) => {
    pendingReadyWaiters.push({ resolve, reject });
    sendUci('isready');
  });
}

function rejectAllPending(message) {
  const err = new Error(message);
  while (pendingUciWaiters.length > 0) {
    pendingUciWaiters.shift().reject(err);
  }
  while (pendingReadyWaiters.length > 0) {
    pendingReadyWaiters.shift().reject(err);
  }
  if (activeSearch) {
    const { requestId, reject } = activeSearch;
    activeSearch = null;
    reject(Object.assign(err, { requestId }));
  }
}

function handleEngineLine(rawLine) {
  if (typeof rawLine !== 'string') return;
  const line = rawLine.trim();
  if (!line) return;

  if (line === 'uciok') {
    const waiter = pendingUciWaiters.shift();
    if (waiter) waiter.resolve();
    return;
  }

  if (line === 'readyok') {
    const waiter = pendingReadyWaiters.shift();
    if (waiter) waiter.resolve();
    return;
  }

  if (line.startsWith('info ') && activeSearch) {
    const parsed = parseInfoLine(line);
    if (parsed && parsed.score) {
      const pvIndex = parsed.multipv ?? 1;
      activeSearch.latestByPv.set(pvIndex, parsed);
      if (pvIndex === 1) {
        activeSearch.latestInfo = parsed;
      }
      self.postMessage({
        type: 'search:info',
        requestId: activeSearch.requestId,
        info: parsed,
      });
    }
    return;
  }

  if (line.startsWith('bestmove ') && activeSearch) {
    const match = line.match(/^bestmove\s+(\S+)(?:\s+ponder\s+(\S+))?/);
    const bestMove = match && match[1] !== '(none)' ? match[1] : null;
    const ponder = match?.[2] && match[2] !== '(none)' ? match[2] : null;

    const current = activeSearch;
    activeSearch = null;

    const latest = current.latestInfo;
    const multiPv = Array.from(current.latestByPv.entries())
      .sort(([a], [b]) => a - b)
      .map(([, info]) => ({
        multipv: info.multipv ?? 1,
        score: info.score ?? null,
        pv: info.pv ?? [],
        depth: info.depth ?? null,
      }));

    postStatus('ready');
    current.resolve({
      fen: current.fen,
      bestMove,
      ponder,
      evaluation: latest?.score ?? null,
      pv: latest?.pv ?? [],
      depth: latest?.depth ?? null,
      seldepth: latest?.seldepth ?? null,
      nodes: latest?.nodes ?? null,
      nps: latest?.nps ?? null,
      timeMs: latest?.timeMs ?? null,
      multiPv,
      stopped: current.cancelled,
    });
  }
}

async function ensureInitialized() {
  if (initialized && engine) return;
  if (initPromise) return initPromise;

  postStatus('loading');

  initPromise = (async () => {
    try {
      const jsUrl = resolveAssetUrl(engineJsUrl);
      const wasmUrl = resolveAssetUrl(engineWasmUrl);
      engine = new Worker(`${jsUrl}#${encodeURIComponent(wasmUrl)}`);

      engine.onmessage = (event) => handleEngineLine(event.data);
      engine.onerror = (event) => {
        const message = event?.message || 'Stockfish WASM worker error.';
        initialized = false;
        initPromise = null;
        postStatus('error', { message });
        postError(activeSearch?.requestId, 'ENGINE_ERROR', message);
        rejectAllPending(message);
      };
      engine.onmessageerror = () => {
        const message = 'Failed to deserialize message from Stockfish WASM worker.';
        postError(activeSearch?.requestId, 'ENGINE_MESSAGE_ERROR', message);
      };

      await waitForUciOk();
      await waitForReady();
      appliedOptions = { ...DEFAULT_UCI_OPTIONS };
      initialized = true;
      postStatus('ready');
    } catch (err) {
      initialized = false;
      initPromise = null;
      if (engine) {
        engine.terminate();
        engine = null;
      }
      postStatus('error', { message: err.message });
      throw err;
    }
  })();

  return initPromise;
}

function applyUciOptions(options = {}) {
  const raw = options && typeof options === 'object' ? options : {};

  // Reset sticky strength/MultiPV options to defaults when omitted so Play vs AI
  // difficulty settings never leak into subsequent Game Review evaluations.
  const desired = {
    ...DEFAULT_UCI_OPTIONS,
    ...raw,
  };

  if (desired.skillLevel !== undefined && desired.skillLevel !== null) {
    const skill = Number(desired.skillLevel);
    if (!Number.isInteger(skill) || skill < 0 || skill > 20) {
      throw Object.assign(new Error('Skill Level must be an integer between 0 and 20.'), {
        code: 'INVALID_OPTION',
      });
    }
    desired.skillLevel = skill;
  }

  desired.limitStrength = Boolean(desired.limitStrength);

  if (desired.limitStrength && desired.uciElo !== undefined && desired.uciElo !== null) {
    const elo = Number(desired.uciElo);
    if (!Number.isFinite(elo) || elo < 1320 || elo > 3190) {
      throw Object.assign(new Error('UCI_Elo must be between 1320 and 3190 for Stockfish 19.'), {
        code: 'INVALID_OPTION',
      });
    }
    desired.uciElo = Math.round(elo);
  } else {
    delete desired.uciElo;
  }

  const optionMap = {
    skillLevel: 'Skill Level',
    limitStrength: 'UCI_LimitStrength',
    uciElo: 'UCI_Elo',
    multiPv: 'MultiPV',
    hashMb: 'Hash',
  };

  for (const [key, uciName] of Object.entries(optionMap)) {
    const nextValue = desired[key];
    if (nextValue !== undefined && nextValue !== null && appliedOptions[key] !== nextValue) {
      sendUci(`setoption name ${uciName} value ${nextValue}`);
      appliedOptions[key] = nextValue;
    }
  }
}

async function runSearch(requestId, payload = {}) {
  const {
    fen,
    moves,
    depth = 12,
    movetimeMs,
    nodes,
    newGame = false,
    options,
  } = payload;

  const fenError = validateFen(fen);
  if (fenError) {
    throw Object.assign(new Error(fenError), { code: 'INVALID_FEN' });
  }

  await ensureInitialized();

  if (newGame) {
    sendUci('ucinewgame');
  }

  applyUciOptions(options);

  await waitForReady();

  const moveSuffix = Array.isArray(moves) && moves.length > 0 ? ` moves ${moves.join(' ')}` : '';
  sendUci(`position fen ${fen.trim()}${moveSuffix}`);

  let goCommand = `go depth ${Number(depth) || 12}`;
  if (Number.isFinite(movetimeMs) && movetimeMs > 0) {
    goCommand = `go movetime ${Math.round(movetimeMs)}`;
  } else if (Number.isFinite(nodes) && nodes > 0) {
    goCommand = `go nodes ${Math.round(nodes)}`;
  }

  postStatus('thinking', { requestId });

  return new Promise((resolve, reject) => {
    activeSearch = {
      requestId,
      fen: fen.trim(),
      latestInfo: null,
      latestByPv: new Map(),
      cancelled: false,
      resolve,
      reject,
    };
    sendUci(goCommand);
  });
}

function enqueueCommand(task) {
  const next = commandQueue.then(task, task);
  // Keep the queue chain alive even if an individual task rejects.
  commandQueue = next.catch(() => {});
  return next;
}

self.onmessage = async (event) => {
  const { type, requestId, payload } = event.data || {};

  try {
    switch (type) {
      case 'init': {
        await enqueueCommand(async () => {
          await ensureInitialized();
          postStatus('ready');
          self.postMessage({ type: 'init:ok', requestId });
        });
        break;
      }

      case 'search': {
        const result = await enqueueCommand(() => runSearch(requestId, payload));
        self.postMessage({ type: 'search:result', requestId, result });
        break;
      }

      case 'stop': {
        if (activeSearch && engine) {
          activeSearch.cancelled = true;
          sendUci('stop');
        }
        self.postMessage({ type: 'stop:ok', requestId });
        break;
      }

      case 'newgame': {
        await enqueueCommand(async () => {
          await ensureInitialized();
          sendUci('ucinewgame');
          await waitForReady();
          self.postMessage({ type: 'newgame:ok', requestId });
        });
        break;
      }

      case 'quit': {
        rejectAllPending('Stockfish worker terminated.');
        if (engine) {
          try {
            sendUci('quit');
          } catch {
            // Ignore errors while shutting down.
          }
          engine.terminate();
          engine = null;
        }
        initialized = false;
        initPromise = null;
        appliedOptions = { ...DEFAULT_UCI_OPTIONS };
        commandQueue = Promise.resolve();
        postStatus('idle');
        self.postMessage({ type: 'quit:ok', requestId });
        break;
      }

      default: {
        postError(requestId, 'UNKNOWN_COMMAND', `Unsupported worker command "${type}".`);
      }
    }
  } catch (err) {
    postError(requestId, err.code || 'WORKER_ERROR', err.message || 'Stockfish worker failed.');
  }
};
