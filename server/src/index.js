import http from 'node:http';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import app from './app.js';
import { initSocket } from './socket/index.js';

const server = http.createServer(app);
initSocket(server);

await connectDB();

server.listen(env.PORT, () => {
  console.log(`[server] listening on http://localhost:${env.PORT}`);
});
