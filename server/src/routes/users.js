import { Router } from 'express';
import Game from '../models/Game.js';
import User, { toPublicUser } from '../models/User.js';
import { getUserRatingHistory } from '../services/rating.service.js';

const router = Router();

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findUserByUsername(rawUsername) {
  const name = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  if (!name) return null;
  return User.findOne({ username: new RegExp(`^${escapeRegex(name)}$`, 'i') });
}

router.get('/:username', async (req, res) => {
  try {
    const user = await findUserByUsername(req.params.username);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'Player not found.' },
      });
    }

    const history = await getUserRatingHistory(user._id);
    const ratingHistory = { bullet: [], blitz: [], rapid: [] };
    for (const entry of history) {
      if (ratingHistory[entry.category]) {
        ratingHistory[entry.category].push({
          rating: entry.rating,
          gameId: entry.gameId.toString(),
          at: entry.at,
        });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        user: toPublicUser(user),
        ratingHistory,
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load user profile.' },
    });
  }
});

router.get('/:username/games', async (req, res) => {
  try {
    const user = await findUserByUsername(req.params.username);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'Player not found.' },
      });
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const filter = {
      $or: [{ white: user._id }, { black: user._id }],
      status: { $in: ['FINISHED', 'ABORTED', 'VOIDED'] },
    };

    const [games, total] = await Promise.all([
      Game.find(filter)
        .sort({ endedAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Game.countDocuments(filter),
    ]);

    const playerIds = new Set();
    for (const g of games) {
      if (g.white && g.white !== 'AI') playerIds.add(g.white.toString());
      if (g.black && g.black !== 'AI') playerIds.add(g.black.toString());
    }
    const users =
      playerIds.size > 0
        ? await User.find({ _id: { $in: [...playerIds] } }, 'username').lean()
        : [];
    const nameMap = new Map(users.map((u) => [u._id.toString(), u.username]));

    const items = games.map((g) => {
      const wId = g.white?.toString();
      const bId = g.black?.toString();
      return {
        id: g._id.toString(),
        white: wId,
        black: bId,
        whiteName: g.white === 'AI' ? `Stockfish AI (Lv ${g.aiLevel ?? '?'})` : (nameMap.get(wId) ?? 'Player'),
        blackName: g.black === 'AI' ? `Stockfish AI (Lv ${g.aiLevel ?? '?'})` : (nameMap.get(bId) ?? 'Player'),
        timeControl: g.timeControl,
        rated: Boolean(g.rated),
        mode: g.mode,
        status: g.status,
        result: g.result ?? null,
        endReason: g.endReason ?? null,
        ratingBefore: g.ratingBefore ?? { w: null, b: null },
        ratingDelta: g.ratingDelta ?? { w: null, b: null },
        moveCount: Array.isArray(g.moves) ? g.moves.length : 0,
        createdAt: g.createdAt,
        endedAt: g.endedAt ?? null,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        items,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load player games.' },
    });
  }
});

export default router;
