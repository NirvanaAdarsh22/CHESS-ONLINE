import mongoose from 'mongoose';
import { env } from './env.js';

export async function connectDB() {
  try {
    await mongoose.connect(env.MONGODB_URI);
    console.log(`[db] connected to ${mongoose.connection.name}`);
  } catch (err) {
    // Keep the server running so teammates without MongoDB can still work on other parts.
    console.error(`[db] connection failed: ${err.message}`);
  }
}

export function dbStatus() {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  return states[mongoose.connection.readyState] ?? 'unknown';
}
