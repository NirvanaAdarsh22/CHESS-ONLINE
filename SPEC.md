# Chess Arena: Implementation Spec

Source of truth: **PS 02 "Online Chess Arena (AI Based)"**, W3Grads End-Term. This file condenses it for coding.
Items marked _(team convention)_ are our own decisions where the PS leaves a choice open.

> **Core rule:** the server is the referee. Clients only *propose* moves. The server validates legality, owns the
> clocks, detects every game end and changes ratings. Evaluators will try to cheat over the socket.

---

## 1. Priorities

P0 = mandatory to pass · P1 = needed for high marks · P2 = bonus

| ID | Requirement | P |
| --- | --- | --- |
| AUTH-1 | Signup/login/logout, JWT, protected routes; **socket authenticated with the same JWT** | P0 |
| PLAY-1 | Matchmaking for 1+0, 3+2, 5+0, 10+0; rating band ±100, +50 every 10 s | P0 |
| PLAY-2 | Server-validated moves (chess.js): promotion, castling, en passant; illegal moves rejected | P0 |
| PLAY-3 | Server-owned clocks with increment; timeout detected even if the loser sends nothing | P0 |
| PLAY-4 | Game end: checkmate, stalemate, threefold, 50-move, insufficient material, resign, timeout, draw agreement, abort | P0 |
| PLAY-5 | Reconnection: full restore (FEN, move list, clocks, chat) after refresh or drop | P0 |
| AI-1 | Play vs AI: Stockfish WASM in a Web Worker, ≥ 6 levels (skill + depth/movetime) | P0 |
| AI-2 | AI "thinking" state; never blocks the UI thread | P0 |
| RATE-1 | Elo per category (bullet/blitz/rapid) after rated games; rating history stored | P0 |
| REV-1 | Game Review: eval per position, eval graph, move classification, accuracy % per side | P0 |
| PROF-1 | Profile: ratings per category, rating graph, W/L/D, recent games, PGN export | P0 |
| PLAY-6 | Challenge a friend via link (casual/rated, chosen time control and colour) | P1 |
| REV-2 | Analysis cached per game (computed once) | P1 |
| COACH-1 | AI coach explains a selected move from engine data (best move, eval before/after, PV) | P1 |
| SPEC-1 | Spectate live games; live games list on home | P1 |
| CHAT-1 | In-game chat, profanity filter, can be disabled | P1 |
| ADM-1 | Admin: live games count, users, reports queue, ban, void game (revert ratings) | P1 |
| PLAY-7 | Draw offers, takebacks (casual only), premoves | P2 |
| COACH-2 | Post-game summary: 3 key moments + 1 thing to practise | P2 |
| CHEAT-1 | Flag accounts with > 95% accuracy over 5+ rated games | P2 |
| PUZ-1 | Puzzles from your own blunders | P2 |

**Build order (from PS):** Foundation (auth, socket auth, board, chess.js both sides) → Core game (matchmaking → moves →
clocks → game end → ratings) → AI & review → Polish (reconnect, spectate, coach, profile charts) → Ship.

**Team ownership (from PS):**
- **Realtime lead:** socket auth, game handlers, per-game lock, clocks, reconnection, spectating.
- **Game logic:** matchmaking, end detection, Elo and transactions, AI game saving.
- **Frontend lead:** board UX, clocks, game room, lobby, sounds, mobile.
- **Analysis/AI:** Stockfish worker, review page, classification and accuracy, AI coach.

---

## 2. Roles & permissions

| Action | Admin | Player | Spectator |
| --- | --- | --- | --- |
| Join queue / challenge friend / play AI | no | yes | no |
| Move, resign, draw, abort, chat | no | own game (move: own turn) | no |
| Watch live game | yes | yes | yes (anyone with link, read-only, no chat) |
| Game Review + coach | yes | any finished game | no |
| Report a player | no | yes | no |
| Ban user / void game | yes | no | no |

---

## 3. Feature requirements

### Authentication
- Register, login, logout; bcrypt hashes; JWT access token (refresh token is a bonus).
- Header `Authorization: Bearer <token>` _(team convention: header, not cookie)_.
- Protected routes on both client and server; role check (`PLAYER` | `ADMIN`) on admin endpoints.
- Socket.io handshake verifies the JWT in `io.use` middleware and sets `socket.data.userId`.
- Banned users get `403` and their socket is disconnected.
- Login and signup forms: validation and a show/hide password toggle.

### Time controls
| Control | baseMs | incMs | Category |
| --- | --- | --- | --- |
| 1+0 | 60000 | 0 | bullet |
| 3+2 | 180000 | 2000 | blitz |
| 5+0 | 300000 | 0 | blitz _(team convention)_ |
| 10+0 | 600000 | 0 | rapid _(team convention)_ |

### Matchmaking
- Queue by time control (and rated flag). Match when the rating gap is within the band.
- Band starts at **±100** and widens **+50 every 10 s**. After 60 s alone, widen to **±400** and offer "Play AI instead".
- Colours are assigned randomly. The server creates the game and emits `match:found` to both players.

### Game lifecycle
| From → To | Who | When |
| --- | --- | --- |
| WAITING → ACTIVE | System | Both joined. White's clock starts only after White's first move |
| WAITING → ABORTED | Player/System | No first move within **20 s** (`ABORT_WINDOW_MS`), or abort before move 2. Unrated |
| ACTIVE → FINISHED | System | Mate / stalemate / draw rule / timeout / resign / draw agreed |
| FINISHED → VOIDED | Admin | Cheating confirmed. Rating deltas reverted |

### Server-authoritative moves
- **One function owns the truth:** `applyMove({ gameId, colour, uci, promotion, moveNo })` in `server/src/socket/liveGames.js` (Realtime). Socket handlers, AI games and tests all go through it.
- Game Logic plugs in through hooks _(team convention)_: `startLiveGame({ gameId, white, black, fen?, timeControl? })` when a game starts; `setMoveHandler(fn)` to persist each move **before** it becomes official (if it throws, the move is rejected with `INTERNAL` and nothing changes); `setGameEndHandler(fn)` to save the result and return `{ w, b }` rating deltas for `game:over`.
- Checks, in order: game is ACTIVE (a fallen flag ends it first) → user is a player → the socket has joined the game → `moveNo` is not ahead of the server (`STALE_MOVE`) → it is their turn (`NOT_YOUR_TURN`) → `moveNo` equals the current ply (otherwise `STALE_MOVE`) → chess.js accepts the move.
- A pawn reaching the last rank without `promotion` is rejected; the UI shows a promotion picker.
- Moves for one game are processed **sequentially** (in-memory async queue keyed by `gameId`). All player actions and the flag/abort timers share this queue. Single server process only; several instances would need a shared lock or sticky routing.
- Persist with an atomic update conditioned on the previous ply count. `moves` is append-only.
- Errors go back in the ack (or as `game:error`) with the codes listed in §5. Rejected moves are never applied.

### Server-authoritative clocks
- Never trust client time. Use server timestamps only.
- Store `wMs`, `bMs` and `lastMoveAt`. Don't tick the DB every second.
- On a move: `elapsed = now - lastMoveAt`. If `mover.timeLeft - elapsed <= 0`, the result is TIMEOUT. Otherwise `mover.timeLeft = mover.timeLeft - elapsed + incMs` and `lastMoveAt = now`.
- Remaining time for the side to move is `timeLeft - (now - lastMoveAt)`. Clients render it from the last server snapshot.
- A server timer per game (or one ticker scanning ACTIVE games every **250 ms**) catches timeouts after a player closes the tab.
- **Timeout vs insufficient material:** if the side with time left cannot mate (e.g. lone king), the result is a **draw**.

### Game-ending conditions
`CHECKMATE`, `STALEMATE`, `REPETITION` (threefold), `FIFTY_MOVE`, `INSUFFICIENT`, `RESIGN`, `TIMEOUT`, `AGREEMENT`, `ABANDONED` (win claimed after the opponent's reconnect grace period), plus abort (status ABORTED, reason `ABORTED`, result `null`).
Results: `1-0` | `0-1` | `½-½`. All are detected on the server, which then emits `game:over`.

### Reconnection
- `game:join { gameId }` → server replies `game:state` with the full snapshot (FEN, moves, clocks, players, chat, status).
- The mover's clock keeps running while they are disconnected.
- The opponent receives `opponent:status { gameId, colour, connected, since, claimableAt? }`. After **> 60 s** disconnected (`claimableAt`), the connected player may send `game:claim-win` (result reason `ABANDONED`), or the clock simply runs out.
- A client that notices a `moveNo` gap sends `game:sync { gameId }` to get a fresh `game:state` without re-joining.
- Same user in two tabs: both stay in sync, moves from either are valid, no double processing.
- `game:state` never includes hidden or internal fields.

### Ratings / Elo
```
expected(A) = 1 / (1 + 10 ^ ((Rb - Ra) / 400))
newRating(A) = round(Ra + K * (score - expected(A)))     // score: 1 / 0.5 / 0
```
- **K = 32 flat** _(team convention, matches `ELO_K=32` and the PS worked example; the PS also allows 40/20 by games played)_.
- Everyone starts at **1200** in each category. Ratings are separate per bullet/blitz/rapid.
- Update both players **and** set the game to FINISHED in **one MongoDB transaction**.
- Store `ratingBefore {w,b}` and `ratingDelta {w,b}` on the game (needed for voiding). Show the exact deltas on the result screen.
- Worked check: 1200 vs 1260, the 1200 player wins → expected 0.4145 → **+19 (1219) / −19 (1241)**.
- AI games are **always unrated**; the "vs AI" record is tracked separately.
- Transactions need a replica set: Atlas works; a local standalone `mongod` does not.

### Rating history
- Each rated game inserts one `ratinghistory` doc per player: `{ userId, category, rating, gameId, at }`.
- It powers the profile rating chart. Voiding a game also reverts it.

### Stockfish AI / Play vs AI
- Stockfish (npm `stockfish`, WASM) runs in a **Web Worker** (`client/src/workers/stockfish.worker.js`), never on the main thread.
- Level slider **1–8** (≥ 6 required). Each level maps to skill level plus depth/movetime, and levels must feel different.
- `POST /games/ai {level, colour, timeControl}` creates the game. Moves are saved through `POST /games/ai/:id/moves` and validated server-side with chess.js.
- Shows a "thinking…" indicator. A hint button is P2.

### Game Review
- Engine eval for every position at **depth 12–14**, computed in a worker with a progress %. The UI stays usable.
- Eval bar, eval graph (click to jump), board navigation with ←/→, move list with classification icons, accuracy cards per side.
- Cached once per game in `analyses` (`GET` returns the cache or 404; `POST` stores the validated worker result).

### Move classification
Eval loss from the mover's point of view, in pawns: `loss = evalBefore(best) - evalAfter(played)`

| Best | Excellent | Good | Inaccuracy | Mistake | Blunder |
| --- | --- | --- | --- | --- | --- |
| ≤ 0.05 | ≤ 0.2 | ≤ 0.5 | ≤ 1.0 | ≤ 2.0 | > 2.0 |

Icons: `!! ! ?! ? ??`. Colour must never be the only signal.

### Accuracy
```
winPct(cp) = 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)
moveAcc    = 103.1668 * exp(-0.04354 * (winBefore - winAfter)) - 3.1669   // clamp 0..100
```
Per-side accuracy is the average of that side's `moveAcc` values _(team convention)_.

### AI Coach
- `POST /coach/explain {gameId, ply}` returns the explanation text. The LLM key (`AI_API_KEY`) stays on the server.
- Send **only structured facts**: FEN before, played move, best move, PV, eval before and after.
- The prompt forbids moves that aren't in the PV. Explain in about 80 words or fewer for a roughly 1200-rated player.
- P2: post-game summary with 3 key moments and 1 thing to practise.

### Profile (`/u/:username`)
Rating cards per category, rating history chart, results donut (W/L/D), recent games table, PGN download (`GET /games/:id/pgn`).

### Spectating (`/watch/:id`)
Read-only board and clocks, viewer count; anyone with the link can watch. Spectators join the game room but every action event from them is rejected. They cannot chat. The live games list (`GET /games/live`) appears on the home page.

### Chat
- `chat:message { gameId, text }`, for the two players only.
- Text is escaped and passed through a profanity filter. A mute or disable option is required.
- Rate limit is 2 messages/s. Chat history is restored on reconnect.

### Challenges
`POST /challenges` creates a link token with time control, rated flag and colour. The challenge has a TTL expiry (`expiresAt`). Opening the link creates a game with `mode: CHALLENGE`.

### Admin (`/admin`)
- KPIs: online users, live games, games today.
- Reports queue, users table with ban, and void game.
- Voiding sets the game to VOIDED and reverts `ratingDelta` for both players in a transaction.
- P2: cheat flag for accuracy above 95% over 5 or more rated games.

### Pages
`/` lobby (quick-pair per time control, Play AI, Challenge, live games, online count, your ratings) · `/login` `/signup` ·
`/game/:id` · `/ai` · `/review/:gameId` · `/watch/:id` · `/u/:username` · `/leaderboard` (per category, paginated) · `/admin`

**Game room needs:** board (drag and click, legal-move dots, last-move and check highlight), both clocks (red under 10 s), SAN move list, resign/draw/abort, chat, connection badge, and a result modal with the rating change and a rematch button.

---

## 4. REST API conventions

- Base URL **`/api/v1`**. JSON bodies.
- Success: `{ success: true, data, message? }`
- Error: `{ success: false, error: { code: 'VALIDATION_ERROR', message, details? } }`. Errors come from central error middleware and never include stack traces.
- Status codes: 200, 201, 400 validation, 401 unauthenticated, 403 wrong role or banned, 404, 409 conflict, 429 rate limited, 500.
- List endpoints: `?page=1&limit=20&sort=-createdAt&search=` → `{ items, page, limit, total, totalPages }`.
- Validate every body on the server _(team convention: zod)_.

| Method | Endpoint | Access |
| --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | Public |
| GET | `/auth/me` (user + ratings) | Auth |
| GET | `/games/:id`, `/games/:id/pgn`, `/games/live` | Public |
| POST | `/games/ai`, `/games/ai/:id/moves` | Player |
| POST | `/challenges` | Player |
| GET / POST | `/games/:id/analysis` | Player |
| POST | `/coach/explain` | Player |
| GET | `/users/:username`, `/users/:username/games` | Public |
| GET | `/leaderboard?category=blitz` | Public |
| POST | `/reports` | Player |
| GET / PATCH | `/admin/reports`, `/admin/users/:id`, `/admin/games/:id/void` | Admin |

---

## 5. Socket.io event conventions

Naming is `domain:action`. Every handler checks: the socket is authenticated → the user is a player in this game → the game is ACTIVE → it is their turn (for moves).
Rate limits per connection: **10 moves/s**, **2 chat/s**. Every other game event is also limited to 10/s per event. Excess events get `RATE_LIMITED`.

**Connection.** `io({ auth: { token } })` (or `Authorization: Bearer <token>`). No token = guest (may spectate only). An invalid or expired token refuses the connection with `UNAUTHORIZED`. Tokens are checked at connect time only.

**Acks.** Every C→S event takes an ack callback: `{ success: true, data }` or `{ success: false, error: { code, message } }`. Without an ack, errors are emitted as `game:error { event, code, message }` (`socket:error` for non-game events).

**Error codes:** `BAD_REQUEST` · `UNAUTHORIZED` · `FORBIDDEN` (spectator acting) · `NOT_FOUND` · `ILLEGAL_MOVE` · `PROMOTION_REQUIRED` · `NOT_YOUR_TURN` · `STALE_MOVE` · `GAME_OVER` · `RATE_LIMITED` · `INTERNAL`.

| Dir | Event | Payload |
| --- | --- | --- |
| C→S | `queue:join` / `queue:leave` | `{ timeControl: "3+2", rated: true }` |
| S→C | `match:found` | `{ gameId, colour, opponent: { username, rating } }` |
| C→S | `game:join` | `{ gameId }` → ack and `game:state` with the full snapshot. Players and spectators. Max **10** games per connection |
| C→S | `game:sync` | `{ gameId }` → fresh `game:state` (e.g. after a `moveNo` gap) |
| C→S | `game:leave` | `{ gameId }` |
| S→C | `game:state` | `{ gameId, role, players: { w, b }, viewers, presence, initialFen, fen, turn, moveNo, moves[], status, result, endReason, ratingDelta, drawOffer, clocks, clockRunning, timeControl, serverTs }` |
| C→S | `game:move` | `{ gameId, uci: "e2e4", promotion?: "q", moveNo }` (`moveNo` = plies already played; the promotion may also be the 5th uci char) |
| S→C | `game:moved` | `{ gameId, san, uci, fen, clocks: { w, b }, turn, moveNo, serverTs }` |
| S→C | `game:error` | `{ event, code, message }` (only when the client sent no ack) |
| C→S | `game:resign` / `game:draw-offer` / `game:draw-accept` / `game:abort` / `game:claim-win` | `{ gameId }` |
| S→C | `game:draw-offered` | `{ gameId, by, serverTs }` (a move by the receiver declines it) |
| S→C | `game:over` | `{ gameId, status, result: "1-0", reason: "TIMEOUT", ratingDelta: { w: 19, b: -19 }, clocks, serverTs }` |
| S→C | `opponent:status` | `{ gameId, colour, connected, since, claimableAt? }` |
| both | `chat:message` | `{ gameId, text }` |

A player must `game:join` before acting in a game, so the acting tab receives the broadcasts and presence stays accurate. A finished game stays in memory for **10 min** (`game:state` still works). After that, socket calls return `NOT_FOUND` and the client loads the game over REST.

Each game uses one Socket.io room, `game:<gameId>`, shared by players and spectators _(team convention)_.

---

## 6. MongoDB collections

**users**: `username`, `email` (unique, indexed) · `passwordHash` (bcrypt, `select: false`) · `role` PLAYER|ADMIN ·
`ratings { bullet, blitz, rapid }` (default 1200) · `stats { wins, losses, draws }` per category plus vsAI · `isBanned`, `flagged`

**games**: `white`, `black` (ObjectId → users, or `"AI"` with `aiLevel`) · `timeControl { baseMs, incMs, category }` ·
`rated` · `mode` MATCHMAKING|CHALLENGE|AI · `status` WAITING|ACTIVE|FINISHED|ABORTED|VOIDED ·
`moves [{ san, uci, fen, by, timeLeftMs, at }]` (append-only) · `fen`, `turn` (denormalised for fast restore) ·
`clocks { wMs, bMs, lastMoveAt }` (server source of truth) · `result` 1-0|0-1|½-½ ·
`endReason` CHECKMATE|TIMEOUT|RESIGN|STALEMATE|REPETITION|FIFTY_MOVE|INSUFFICIENT|AGREEMENT|ABANDONED · `ratingBefore {w,b}`, `ratingDelta {w,b}`

| Collection | Key fields |
| --- | --- |
| analyses | `gameId` (unique), `depth`, `evals [{ ply, cp \| mate, bestUci, pv[] }]`, `classifications[]`, `accuracy { w, b }`, `createdAt` |
| ratinghistory | `userId`, `category`, `rating`, `gameId`, `at` |
| challenges | `from`, `to?`, `token`, `timeControl`, `rated`, `colour`, `expiresAt` (TTL index) |
| reports | `reporterId`, `reportedId`, `gameId`, `reason`, `status`, `reviewedBy` |
| chats | `gameId`, `messages [{ userId, text, at }]` |

---

## 7. Business rules & edge cases (must handle)

| Scenario | Expected |
| --- | --- |
| Both players send a move at the same time | Only the side to move is accepted; the other gets `NOT_YOUR_TURN` |
| Move sent for a finished game, or by a non-player | `game:error`, never applied |
| Duplicate or stale move (wrong `moveNo`) | Rejected |
| Player refreshes mid-game | `game:state` restores everything; clock kept running |
| Opponent disconnected > 60 s | Countdown; claim win (P1) or the clock runs out |
| Same user in two tabs | In sync, no double processing |
| Promotion without a piece | Rejected; UI shows the picker |
| Alone in queue for 60 s | Band ±400; offer "Play AI instead" |
| 120-move game analysis | Worker with progress %, UI usable, result cached |
| Banned user joins queue | 403 + socket disconnected |
| Timeout but the side with time can't mate | Draw |

Also: ratings change **only** on the server; AI games are unrated; analysis is computed once per game.

---

## 8. Security requirements

- bcrypt passwords; JWT on REST **and** socket handshake; authorization checked on every protected endpoint and socket handler, not just hidden buttons.
- `helmet`, CORS restricted to `CLIENT_URL`, `express-rate-limit` on `/auth/*`, per-socket event rate limits.
- Validate every request body on the server, and every form on the client with inline errors. Sanitise input and escape chat.
- No secrets in git: everything goes in `.env`, and `.env.example` documents every variable with a comment. No hard-coded URLs.
- Never leak internal fields (`passwordHash`, flags) in API responses or `game:state`.

---

## 9. Production-grade baseline (graded)

Central error middleware with a consistent error shape · loading, empty, error and success states on every data screen ·
responsive at 360px, tablet and desktop with no horizontal scroll · ESLint/Prettier · **seed script**: 6+ users across rating ranges, 20+ finished games with PGN.

UI theme: dark, wooden-modern. Background `#161512`, surface `#262421`, light square `#EEEED2`, dark square `#769656`,
accent `#F5A524`, danger/low time `#E5484D`. Clock shows tenths under 10 s; pieces animate in 150 ms; optional sounds; connection badge green/amber/red.
Moves are optimistic: the client shows the move immediately and rolls back if the server rejects it.

---

## 10. Submission & demo

1. GitHub repo; the default branch holds the final code; **every member commits from their own account**.
2. README from the PS template: team table, live links, stack, feature checklist, architecture, local setup, test credentials, API docs, known limitations.
3. `.env.example` with every variable and a one-line comment.
4. Live deploy: frontend on Vercel/Netlify, sockets on Render/Railway/Fly (**not** Vercel), Atlas. If deployment isn't possible, the local setup must work flawlessly.
5. Demo video (3–5 min) covering every P0 feature end to end, following the PS walkthrough (Riya vs Kabir, 3+2).
6. Test credentials, one per role, e.g. `admin@demo.com / Admin@123`.
7. **PROMPTS.md**: the 10–20 key prompts in order, each with a one-line note.
8. Two-browser demo: a full blitz game including a disconnect and reconnect, plus a timeout loss.
9. Anti-cheat proof: send an illegal move over the socket from dev tools and show the server rejecting it.
10. Postman collection plus a table of every socket event with payloads.

**Viva:** every member must explain their code. Code nobody can explain counts as not implemented.

**Rubric:** real-time engine 18 · clocks and authority 15 · matchmaking and ratings 12 · AI 10 · review and coach 13 · reconnect and spectate 8 · UI 8 · code, deploy and docs 8 · viva and PROMPTS 8 · bonus +10.

---

## 11. Foundation alignment TODO

The current foundation differs from this spec in a few places. Fix these in a small follow-up:
- Routes are mounted at `/api/...`; the spec requires **`/api/v1/...`**.
- `/api/health` responses don't use the `{ success, data }` shape yet.
- The env var is named `MONGODB_URI`; the PS example uses `MONGO_URI`. Also add `AI_API_KEY`, `ELO_K=32` and `ABORT_WINDOW_MS=20000` to `.env.example`.
- Missing pieces: `helmet`, `express-rate-limit`, `zod`, central error middleware, ESLint/Prettier, `PROMPTS.md`, `scripts/seed.js`.
