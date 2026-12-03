import { io } from 'socket.io-client';

// Single shared socket instance. Connects to the same origin (proxied to the backend by Vite).
export const socket = io({ autoConnect: false });
