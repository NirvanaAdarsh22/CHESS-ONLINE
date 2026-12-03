import http from 'node:http';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import app from './app.js';
import { initSocket } from './socket/index.js';
import { installGameLogicBridge, restoreActiveGames } from './socket/gameLogicBridge.js';
import { startQueueTicker } from './socket/queue.handlers.js';

const server = http.createServer(app);
initSocket(server);

await connectDB();
// Live games persist through Game Logic (moves, results, ratings); matchmaking sweeps every second.
installGameLogicBridge();
// Live games are in memory: bring back games that were in progress before a restart.
const { restored, failed } = await restoreActiveGames();
if (restored || failed.length) console.log(`[server] restored ${restored} active game(s)${failed.length ? `, ${failed.length} failed` : ''}`);
startQueueTicker();

server.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT}`);
});
