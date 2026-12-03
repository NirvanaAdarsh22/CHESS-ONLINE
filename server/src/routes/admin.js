import mongoose from 'mongoose';
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import Game from '../models/Game.js';
import RatingHistory from '../models/RatingHistory.js';
import Report from '../models/Report.js';
import User, { toPublicUser } from '../models/User.js';
import { getIO } from '../socket/index.js';

const router = Router();
router.use(requireAuth, requireRole('ADMIN'));

function isStandaloneTxError(err) {
  let cur = err;
  while (cur) {
    const msg = cur.message || '';
    if (
      cur.code === 20 ||
      msg.includes('replica set') ||
      msg.includes('retryable writes')
    ) {
      return true;
    }
    cur = cur.originalError || cur.cause || null;
  }
  return false;
}

router.get('/overview', async (req, res) => {
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    let onlineUsers = 0;
    try {
      onlineUsers = getIO().of('/').sockets.size;
    } catch {
      onlineUsers = 0;
    }

    const [liveGames, gamesToday, openReports, totalUsers] = await Promise.all([
      Game.countDocuments({ status: 'ACTIVE' }),
      Game.countDocuments({ createdAt: { $gte: startOfDay } }),
      Report.countDocuments({ status: 'OPEN' }),
      User.countDocuments({}),
    ]);

    return res.status(200).json({
      success: true,
      data: { onlineUsers, liveGames, gamesToday, openReports, totalUsers },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load admin overview.' },
    });
  }
});

router.get('/reports', async (req, res) => {
  try {
    const reports = await Report.find({})
      .sort({ status: 1, createdAt: -1 })
      .limit(50)
      .lean();

    const userIds = new Set();
    for (const r of reports) {
      userIds.add(r.reporterId.toString());
      userIds.add(r.reportedId.toString());
    }
    const users =
      userIds.size > 0
        ? await User.find({ _id: { $in: [...userIds] } }, 'username isBanned flagged').lean()
        : [];
    const userMap = new Map(users.map((u) => [u._id.toString(), u]));

    const items = reports.map((r) => ({
      id: r._id.toString(),
      gameId: r.gameId.toString(),
      reason: r.reason,
      status: r.status,
      reporter: {
        id: r.reporterId.toString(),
        username: userMap.get(r.reporterId.toString())?.username ?? 'Player',
      },
      reported: {
        id: r.reportedId.toString(),
        username: userMap.get(r.reportedId.toString())?.username ?? 'Player',
        isBanned: Boolean(userMap.get(r.reportedId.toString())?.isBanned),
      },
      createdAt: r.createdAt,
    }));

    return res.status(200).json({ success: true, data: { items } });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load reports.' },
    });
  }
});

router.patch('/reports/:id', async (req, res) => {
  try {
    const status = req.body?.status;
    if (!['OPEN', 'RESOLVED', 'DISMISSED'].includes(status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid report status.' },
      });
    }
    const updated = await Report.findByIdAndUpdate(
      req.params.id,
      { $set: { status, reviewedBy: req.auth.id } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Report not found.' },
      });
    }
    return res.status(200).json({ success: true, data: { id: updated._id.toString(), status: updated.status } });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to update report.' },
    });
  }
});

router.get('/users', async (req, res) => {
  try {
    const users = await User.find({}).sort({ createdAt: -1 }).limit(50);
    return res.status(200).json({
      success: true,
      data: {
        items: users.map((u) => ({
          ...toPublicUser(u),
          isBanned: Boolean(u.isBanned),
          flagged: Boolean(u.flagged),
        })),
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load users.' },
    });
  }
});

router.patch('/users/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid user ID.' },
      });
    }
    if (req.params.id === req.auth.id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'You cannot ban your own admin account.' },
      });
    }

    const updates = {};
    if (typeof req.body?.isBanned === 'boolean') updates.isBanned = req.body.isBanned;
    if (typeof req.body?.flagged === 'boolean') updates.flagged = req.body.flagged;

    const updated = await User.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found.' },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        user: {
          ...toPublicUser(updated),
          isBanned: Boolean(updated.isBanned),
          flagged: Boolean(updated.flagged),
        },
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to update user.' },
    });
  }
});

async function voidGamePersistence(game, session = null) {
  const opts = session ? { session, returnDocument: 'after' } : { returnDocument: 'after' };
  const updatedGame = await Game.findOneAndUpdate(
    { _id: game._id, status: 'FINISHED' },
    { $set: { status: 'VOIDED' } },
    opts
  );
  if (!updatedGame) {
    return { alreadyVoided: true };
  }

  const category = game.timeControl?.category;
  const hasDelta =
    game.rated &&
    category &&
    typeof game.ratingDelta?.w === 'number' &&
    typeof game.ratingDelta?.b === 'number';

  if (hasDelta && game.white !== 'AI' && game.black !== 'AI') {
    const wOutcome = game.result === '1-0' ? 'wins' : game.result === '0-1' ? 'losses' : 'draws';
    const bOutcome = game.result === '0-1' ? 'wins' : game.result === '1-0' ? 'losses' : 'draws';
    const sessionOpt = session ? { session } : {};

    await Promise.all([
      User.updateOne(
        { _id: game.white },
        {
          $inc: {
            [`ratings.${category}`]: -game.ratingDelta.w,
            [`stats.${category}.${wOutcome}`]: -1,
          },
        },
        sessionOpt
      ),
      User.updateOne(
        { _id: game.black },
        {
          $inc: {
            [`ratings.${category}`]: -game.ratingDelta.b,
            [`stats.${category}.${bOutcome}`]: -1,
          },
        },
        sessionOpt
      ),
      RatingHistory.deleteMany({ gameId: game._id }, sessionOpt),
    ]);
  }

  return { alreadyVoided: false, game: updatedGame };
}

router.patch('/games/:id/void', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid game ID.' },
      });
    }

    const game = await Game.findById(req.params.id);
    if (!game) {
      return res.status(404).json({
        success: false,
        error: { code: 'GAME_NOT_FOUND', message: 'Game not found.' },
      });
    }
    if (game.status !== 'FINISHED') {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATE', message: `Cannot void game in status "${game.status}".` },
      });
    }

    let result;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        result = await voidGamePersistence(game, session);
      });
    } catch (err) {
      if (!isStandaloneTxError(err)) throw err;
      result = await voidGamePersistence(game, null);
    } finally {
      await session.endSession();
    }

    if (result.alreadyVoided) {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_STATE', message: 'Game was already voided.' },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        id: game._id.toString(),
        status: 'VOIDED',
        revertedDelta: game.ratingDelta,
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to void game.' },
    });
  }
});

export default router;
