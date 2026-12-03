import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import healthRoutes from './routes/health.js';
import authRoutes from './routes/auth.js';
import gamesRoutes from './routes/games.js';
import usersRoutes from './routes/users.js';
import leaderboardRoutes from './routes/leaderboard.js';
import challengesRoutes from './routes/challenges.js';
import reportsRoutes from './routes/reports.js';
import adminRoutes from './routes/admin.js';
import analysisRoutes from './routes/analysis.js';
import coachRoutes from './routes/coach.js';

const app = express();

app.use(helmet());
app.use(cors({ origin: env.CLIENT_URL, credentials: true }));
app.use(express.json());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many authentication requests. Try again shortly.' },
  },
});

app.use('/api/health', healthRoutes);
app.use('/api/v1/auth', authLimiter, authRoutes);
app.use('/api/v1/games', gamesRoutes);
app.use('/api/v1/users', usersRoutes);
app.use('/api/v1/leaderboard', leaderboardRoutes);
app.use('/api/v1/challenges', challengesRoutes);
app.use('/api/v1/reports', reportsRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1', analysisRoutes);
app.use('/api/v1', coachRoutes);

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: { code: 'NOT_FOUND', message: 'Route not found.' },
  });
});

app.use((err, req, res, _next) => {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  res.status(status).json({
    success: false,
    error: {
      code: err?.code || 'INTERNAL_ERROR',
      message: status >= 500 ? 'An unexpected server error occurred.' : err.message,
    },
  });
});

export default app;
