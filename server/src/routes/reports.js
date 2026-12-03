import mongoose from 'mongoose';
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import Game from '../models/Game.js';
import Report from '../models/Report.js';
import { getPlayerColor } from '../services/game.service.js';

const router = Router();

router.post('/', requireAuth, async (req, res) => {
  try {
    const gameId = req.body?.gameId;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    if (!mongoose.isValidObjectId(gameId) || !reason) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid gameId and reason are required.' },
      });
    }

    const game = await Game.findById(gameId).lean();
    if (!game) {
      return res.status(404).json({
        success: false,
        error: { code: 'GAME_NOT_FOUND', message: 'Game not found.' },
      });
    }

    const myColor = getPlayerColor(game, req.auth.id);
    if (!myColor) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only participants of a game can report an opponent.' },
      });
    }

    const opponentRef = myColor === 'w' ? game.black : game.white;
    if (!opponentRef || opponentRef === 'AI') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Cannot report an AI opponent.' },
      });
    }

    const report = await Report.create({
      reporterId: req.auth.id,
      reportedId: opponentRef,
      gameId: game._id,
      reason,
    });

    return res.status(201).json({
      success: true,
      data: {
        report: {
          id: report._id.toString(),
          gameId: report.gameId.toString(),
          reportedId: report.reportedId.toString(),
          reason: report.reason,
          status: report.status,
          createdAt: report.createdAt,
        },
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to submit report.' },
    });
  }
});

export default router;
