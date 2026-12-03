import { Router } from 'express';
import User from '../models/User.js';

const router = Router();
const VALID_CATEGORIES = new Set(['bullet', 'blitz', 'rapid']);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

router.get('/', async (req, res) => {
  try {
    const category = VALID_CATEGORIES.has(req.query.category) ? req.query.category : 'blitz';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const filter = { isBanned: false };
    if (search) {
      filter.username = new RegExp(escapeRegex(search), 'i');
    }

    const skip = (page - 1) * limit;
    const sortField = `ratings.${category}`;

    const [users, total] = await Promise.all([
      User.find(filter, 'username ratings stats createdAt')
        .sort({ [sortField]: -1, createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    const items = users.map((u, idx) => {
      const catStats = u.stats?.[category] ?? {};
      return {
        rank: skip + idx + 1,
        id: u._id.toString(),
        username: u.username,
        rating: u.ratings?.[category] ?? 1200,
        wins: catStats.wins ?? 0,
        losses: catStats.losses ?? 0,
        draws: catStats.draws ?? 0,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        category,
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
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load leaderboard.' },
    });
  }
});

export default router;
