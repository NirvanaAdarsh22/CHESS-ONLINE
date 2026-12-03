import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// One shared .env lives at the repo root (used by both server and client).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

export const env = {
  PORT: Number(process.env.PORT) || 5000,
  MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/chess-arena',
  JWT_SECRET: process.env.JWT_SECRET || 'dev-only-change-me',
  CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:5173',
  ABORT_WINDOW_MS: Number(process.env.ABORT_WINDOW_MS) || 20000,
  AI_API_KEY: process.env.AI_API_KEY || '',
  AI_MODEL: process.env.AI_MODEL || 'gemini-2.5-flash',
  AI_API_URL: process.env.AI_API_URL || '',
};