import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import {
  AnalysisHttpError,
  getGameAnalysis,
  saveGameAnalysis,
} from '../services/analysis.service.js';

const router = Router();

/**
 * Route-scoped JWT authentication middleware matching server/src/socket/auth.js contract:
 *   Header: Authorization: Bearer <token>
 *   Payload: { sub | id, role, username, isBanned }
 */
export function requireAnalysisAuth(req, res, next) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication token is required.' },
    });
  }

  const token = header.slice(7).trim();
  if (!token) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication token is required.' },
    });
  }

  try {
    const payload = jwt.verify(token, env.JWT_SECRET);
    const userId = payload.sub ?? payload.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Token has no user identifier.' },
      });
    }

    req.user = {
      id: String(userId),
      role: payload.role ?? 'PLAYER',
      username: payload.username ?? null,
      isBanned: Boolean(payload.isBanned),
    };
    return next();
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.';
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message },
    });
  }
}

function sendError(res, err) {
  if (err instanceof AnalysisHttpError) {
    return res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
  }

  return res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
  });
}

router.get('/games/:id/analysis', requireAnalysisAuth, async (req, res) => {
  try {
    const { statusCode, analysis } = await getGameAnalysis(req.params.id, req.user);
    return res.status(statusCode).json({ success: true, data: analysis });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post('/games/:id/analysis', requireAnalysisAuth, async (req, res) => {
  try {
    const { statusCode, cached, analysis } = await saveGameAnalysis(
      req.params.id,
      req.body,
      req.user,
    );
    return res.status(statusCode).json({
      success: true,
      data: analysis,
      message: cached ? 'Cached analysis returned.' : 'Game analysis saved.',
    });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
