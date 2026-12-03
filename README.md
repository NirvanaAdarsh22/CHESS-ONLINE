# Chess Arena

Online multiplayer chess. React + Vite client, Node.js + Express + Socket.io server, MongoDB via Mongoose.

See [SPEC.md](SPEC.md) for requirements.

## Prerequisites

- Node.js 20 or newer
- MongoDB, either local (`mongodb://127.0.0.1:27017`) or an Atlas connection string

## Setup

```bash
# 1. Environment (one shared file at the repo root)
cp .env.example .env        # PowerShell: Copy-Item .env.example .env

# 2. Install
cd server && npm install
cd ../client && npm install
```

## Run (two terminals)

```bash
# Terminal 1: backend on http://localhost:5000
cd server
npm run dev

# Terminal 2: frontend on http://localhost:5173
cd client
npm run dev
```

Open http://localhost:5173. The page shows the API, database and socket status.
Health check: `GET http://localhost:5000/api/health`

If MongoDB is unreachable, the server still starts and the health check reports `db: "disconnected"`.

## Project structure

```
client/                 React + Vite
  src/
    App.jsx             Foundation status page (replace with real pages)
    lib/api.js          fetch wrapper (adds JWT from localStorage)
    lib/socket.js       shared socket.io-client instance
  vite.config.js        dev proxy: /api and /socket.io -> server
server/                 Express + Socket.io
  src/
    index.js            entry: HTTP server + socket + DB connect
    app.js              Express app, middleware, route mounting
    config/env.js       loads root .env
    config/db.js        Mongoose connection
    routes/             REST routes (one file per feature)
    socket/index.js     Socket.io setup (register feature handlers here)
```

Where new code goes:

- Mongoose models: `server/src/models/`
- Route files: `server/src/routes/`, mounted in `server/src/app.js`
- Socket handlers: `server/src/socket/`, registered in `socket/index.js`
- Pages and components: `client/src/pages/`, `client/src/components/`

## Team workflow

- Work on your own `feature/*` branch. Never push to `main` directly.
- Shared files (`server/src/app.js`, `server/src/socket/index.js`, `client/src/App.jsx`) should only get small additions, such as one mount line, to avoid merge conflicts.
