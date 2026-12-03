import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Shared .env lives at the repo root; only VITE_* vars are exposed to the browser.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', '');
  const target = env.VITE_SERVER_URL || 'http://localhost:5000';

  return {
    envDir: '..',
    plugins: [react()],
    server: {
      port: 5173,
      // Proxy API + socket traffic to the backend so the client can use relative URLs.
      proxy: {
        '/api': target,
        '/socket.io': { target, ws: true },
      },
    },
  };
});
