import { Router } from 'express';
import { Chess } from 'chess.js';
import { requireAuth } from '../middleware/auth.js';
import Game from '../models/Game.js';
import User from '../models/User.js';
import { getGameRoom, viewerCount } from '../socket/gameRooms.js';
import {
  GameServiceError,
  TIME_CONTROLS,
  applyMove,
  createGame,
  getGameById,
  getGameState,
  getPlayerColor,
  isGamePlayer,
  resignGame,
  toPublicGame,
} from '../services/game.service.js';

const router = Router();

function sendError(res, err) {
  if (err instanceof GameServiceError) {
    return res.status(err.code === 'NOT_A_PLAYER' ? 403 : err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
  }
  return res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' },
  });
}

async function incrementVsAiStats(userId, humanColor, result) {
  let outcome = 'draws';
  if (result === '1-0') {
    outcome = humanColor === 'w' ? 'wins' : 'losses';
  } else if (result === '0-1') {
    outcome = humanColor === 'b' ? 'wins' : 'losses';
  }
  await User.updateOne(
    { _id: userId },
    { $inc: { [`stats.vsAI.${outcome}`]: 1 } }
  );
}

router.get('/live', async (req, res) => {
  try {
    const games = await Game.find({
      status: 'ACTIVE',
      mode: { $ne: 'AI' },
    })
      .sort({ startedAt: -1, createdAt: -1 })
      .limit(30)
      .lean();

    const userIds = new Set();
    for (const g of games) {
      if (g.white && g.white !== 'AI') userIds.add(g.white.toString());
      if (g.black && g.black !== 'AI') userIds.add(g.black.toString());
    }

    const users =
      userIds.size > 0
        ? await User.find(
            { _id: { $in: [...userIds] } },
            'username ratings'
          ).lean()
        : [];
    const userMap = new Map(users.map((u) => [u._id.toString(), u]));

    const items = games.map((g) => {
      const id = g._id.toString();
      const cat = g.timeControl?.category ?? 'blitz';
      const wId = g.white?.toString();
      const bId = g.black?.toString();
      const wUser = userMap.get(wId);
      const bUser = userMap.get(bId);
      const room = getGameRoom(id);

      return {
        id,
        white: {
          id: wId,
          username: wUser?.username ?? 'White',
          rating: g.ratingBefore?.w ?? wUser?.ratings?.[cat] ?? 1200,
        },
        black: {
          id: bId,
          username: bUser?.username ?? 'Black',
          rating: g.ratingBefore?.b ?? bUser?.ratings?.[cat] ?? 1200,
        },
        timeControl: g.timeControl,
        rated: Boolean(g.rated),
        mode: g.mode,
        moveCount: Array.isArray(g.moves) ? g.moves.length : 0,
        startedAt: g.startedAt ?? g.createdAt,
        viewers: room ? viewerCount(room) : 0,
      };
    });

    return res.status(200).json({ success: true, data: { items } });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get('/:id/pgn', async (req, res) => {
  try {
    const game = await getGameById(req.params.id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }

    const ids = [game.white, game.black].filter((p) => p && p !== 'AI');
    const users =
      ids.length > 0
        ? await User.find({ _id: { $in: ids } }, 'username').lean()
        : [];
    const nameMap = new Map(users.map((u) => [u._id.toString(), u.username]));

    const formatSide = (ref) => {
      if (ref === 'AI') return `Stockfish AI (Lv ${game.aiLevel ?? '?'})`;
      return nameMap.get(ref?.toString()) ?? 'Player';
    };

    const chess = new Chess();
    for (const move of game.moves ?? []) {
      chess.move(move.san || {
        from: move.uci?.slice(0, 2),
        to: move.uci?.slice(2, 4),
        promotion: move.uci?.slice(4, 5) || undefined,
      });
    }

    const tc = game.timeControl
      ? `${Math.round(game.timeControl.baseMs / 1000)}+${Math.round(game.timeControl.incMs / 1000)}`
      : '*';
    const dateStr = (game.createdAt ?? new Date()).toISOString().slice(0, 10).replace(/-/g, '.');
    const pgnResult = game.result === '½-½' ? '1/2-1/2' : game.result || '*';

    chess.setHeader('Event', 'Chess Arena');
    chess.setHeader('Site', 'Chess Arena');
    chess.setHeader('Date', dateStr);
    chess.setHeader('White', formatSide(game.white));
    chess.setHeader('Black', formatSide(game.black));
    chess.setHeader('Result', pgnResult);
    chess.setHeader('TimeControl', tc);

    const pgn = chess.pgn();
    res.setHeader('Content-Type', 'application/x-chess-pgn; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="chess-arena-${game._id.toString()}.pgn"`
    );
    return res.status(200).send(pgn);
  } catch (err) {
    return sendError(res, err);
  }
});

router.get('/:id', async (req, res) => {
  try {
    const game = await getGameState(req.params.id);
    return res.status(200).json({ success: true, data: { game } });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post('/ai', requireAuth, async (req, res) => {
  try {
    const level = Number(req.body?.level ?? 3);
    const colour = req.body?.colour ?? 'w';
    const timeControl = req.body?.timeControl ?? '5+0';

    if (!Number.isInteger(level) || level < 1 || level > 8) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'level must be an integer between 1 and 8.',
        400
      );
    }
    if (!['w', 'b', 'random'].includes(colour)) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'colour must be "w", "b", or "random".',
        400
      );
    }
    if (typeof timeControl !== 'string' || !TIME_CONTROLS[timeControl]) {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        `timeControl must be one of ${Object.keys(TIME_CONTROLS).join(', ')}.`,
        400
      );
    }

    const humanIsWhite =
      colour === 'random' ? Math.random() < 0.5 : colour === 'w';

    const game = await createGame({
      white: humanIsWhite ? req.auth.id : 'AI',
      black: humanIsWhite ? 'AI' : req.auth.id,
      timeControl,
      rated: false,
      mode: 'AI',
      aiLevel: level,
      initialStatus: 'ACTIVE',
    });

    return res.status(201).json({
      success: true,
      data: { game: toPublicGame(game) },
    });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post('/ai/:id/moves', requireAuth, async (req, res) => {
  try {
    const game = await getGameById(req.params.id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }
    if (game.mode !== 'AI') {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'This endpoint only supports AI games.',
        400
      );
    }
    if (!isGamePlayer(game, req.auth.id)) {
      throw new GameServiceError(
        'NOT_A_PLAYER',
        'You are not a player in this AI game.',
        403
      );
    }

    const uci = req.body?.uci;
    const moveNo = Number(req.body?.moveNo);
    const promotion = req.body?.promotion;
    const actor = req.body?.actor === 'AI' ? 'AI' : req.auth.id;

    const moveResult = await applyMove(game._id, actor, uci, moveNo, { promotion });
    if (moveResult.gameOver) {
      const humanColor = getPlayerColor(game, req.auth.id);
      if (humanColor) {
        await incrementVsAiStats(req.auth.id, humanColor, moveResult.gameOver.result);
      }
    }

    return res.status(200).json({ success: true, data: moveResult });
  } catch (err) {
    return sendError(res, err);
  }
});

router.post('/ai/:id/resign', requireAuth, async (req, res) => {
  try {
    const game = await getGameById(req.params.id);
    if (!game) {
      throw new GameServiceError('GAME_NOT_FOUND', 'Game not found', 404);
    }
    if (game.mode !== 'AI') {
      throw new GameServiceError(
        'VALIDATION_ERROR',
        'This endpoint only supports AI games.',
        400
      );
    }
    const humanColor = getPlayerColor(game, req.auth.id);
    if (!humanColor) {
      throw new GameServiceError(
        'NOT_A_PLAYER',
        'You are not a player in this AI game.',
        403
      );
    }

    const finished = await resignGame(game._id, req.auth.id);
    await incrementVsAiStats(req.auth.id, humanColor, finished.result);
    return res.status(200).json({ success: true, data: { game: finished } });
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
