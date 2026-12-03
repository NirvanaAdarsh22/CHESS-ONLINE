/**
 * Main-thread client wrapper around the Stockfish Web Worker.
 *
 * Keeps all UCI/WASM computation off the main thread and exposes a reusable
 * Promise-based API for Play vs AI, AI difficulty levels, Game Review,
 * move classification/accuracy inputs, and AI Coach engine facts.
 */

const DEFAULT_TIMEOUT_MS = 30000;

export class StockfishClient {
  #worker = null;
  #status = 'idle'; // 'idle' | 'loading' | 'ready' | 'thinking' | 'error'
  #lastError = null;
  #nextRequestId = 1;
  #pending = new Map();
  #statusListeners = new Set();

  get status() {
    return this.#status;
  }

  get lastError() {
    return this.#lastError;
  }

  onStatusChange(listener) {
    this.#statusListeners.add(listener);
    listener(this.#status, this.#lastError);
    return () => {
      this.#statusListeners.delete(listener);
    };
  }

  #setStatus(status, error = null) {
    this.#status = status;
    this.#lastError = error;
    for (const listener of this.#statusListeners) {
      listener(status, error);
    }
  }

  #ensureWorker() {
    if (this.#worker) return this.#worker;

    if (typeof Worker === 'undefined') {
      const err = new Error('Web Workers are not supported in this browser.');
      this.#setStatus('error', err.message);
      throw err;
    }

    const worker = new Worker(new URL('../workers/stockfish.worker.js', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'status') {
        this.#setStatus(msg.status, msg.message || null);
        return;
      }

      if (msg.type === 'search:info') {
        const entry = this.#pending.get(msg.requestId);
        entry?.onInfo?.(msg.info);
        return;
      }

      if (msg.type === 'error') {
        const error = Object.assign(new Error(msg.error?.message || 'Stockfish worker error.'), {
          code: msg.error?.code || 'WORKER_ERROR',
        });
        this.#lastError = error.message;
        const entry = msg.requestId != null ? this.#pending.get(msg.requestId) : null;
        if (entry) {
          this.#pending.delete(msg.requestId);
          clearTimeout(entry.timer);
          entry.reject(error);
        } else {
          this.#setStatus('error', error.message);
        }
        return;
      }

      const entry = this.#pending.get(msg.requestId);
      if (!entry) return;

      this.#pending.delete(msg.requestId);
      clearTimeout(entry.timer);

      if (msg.type === 'search:result') {
        entry.resolve(msg.result);
      } else {
        entry.resolve(msg);
      }
    };

    worker.onerror = (event) => {
      const message = event?.message || 'Unexpected Stockfish Web Worker failure.';
      this.#setStatus('error', message);
      this.#rejectAll(new Error(message));
    };

    worker.onmessageerror = () => {
      const message = 'Stockfish Web Worker message deserialization failed.';
      this.#setStatus('error', message);
      this.#rejectAll(new Error(message));
    };

    this.#worker = worker;
    return worker;
  }

  #rejectAll(error) {
    for (const [requestId, entry] of this.#pending.entries()) {
      this.#pending.delete(requestId);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  #sendRequest(type, payload = {}, { onInfo, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const worker = this.#ensureWorker();
    const requestId = this.#nextRequestId++;

    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (!this.#pending.has(requestId)) return;
              this.#pending.delete(requestId);
              if (type === 'init') {
                this.#rejectAll(
                  Object.assign(new Error(`Stockfish "init" timed out after ${timeoutMs}ms.`), {
                    code: 'ENGINE_TIMEOUT',
                  }),
                );
                worker.terminate();
                if (this.#worker === worker) this.#worker = null;
              } else if (type === 'search') {
                worker.postMessage({ type: 'stop', requestId: this.#nextRequestId++ });
              }
              const err = Object.assign(new Error(`Stockfish "${type}" timed out after ${timeoutMs}ms.`), {
                code: 'ENGINE_TIMEOUT',
              });
              this.#setStatus('error', err.message);
              reject(err);
            }, timeoutMs)
          : null;

      this.#pending.set(requestId, { resolve, reject, onInfo, timer });
      worker.postMessage({ type, requestId, payload });
    });
  }

  async init() {
    if (this.#status === 'ready') return;
    if (this.#status === 'idle' || this.#status === 'error') {
      this.#setStatus('loading');
    }
    await this.#sendRequest('init');
  }

  /**
   * Analyze a FEN position and return the engine's best move and evaluation.
   */
  async analyzePosition(
    fen,
    {
      depth,
      movetimeMs,
      nodes,
      moves,
      newGame = false,
      options,
      onInfo,
      timeoutMs = DEFAULT_TIMEOUT_MS,
    } = {},
  ) {
    const resolvedDepth =
      depth !== undefined
        ? depth
        : movetimeMs === undefined && nodes === undefined
          ? 12
          : undefined;

    return this.#sendRequest(
      'search',
      { fen, moves, depth: resolvedDepth, movetimeMs, nodes, newGame, options },
      { onInfo, timeoutMs },
    );
  }

  /**
   * Convenience method for requesting the best move for a position.
   */
  async getBestMove(fen, searchOptions = {}) {
    return this.analyzePosition(fen, searchOptions);
  }

  async stop() {
    if (!this.#worker) return;
    await this.#sendRequest('stop');
  }

  async newGame() {
    await this.#sendRequest('newgame');
  }

  terminate() {
    if (!this.#worker) {
      this.#setStatus('idle');
      return;
    }
    this.#rejectAll(new Error('Stockfish client terminated.'));
    this.#worker.terminate();
    this.#worker = null;
    this.#setStatus('idle');
  }
}

export function createStockfishClient() {
  return new StockfishClient();
}

export const stockfish = new StockfishClient();
