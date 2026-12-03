import crypto from 'node:crypto';
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import Challenge from '../models/Challenge.js';
import User from '../models/User.js';
import { TIME_CONTROLS, createGame, toPublicGame } from '../services/game.service.js';
import { startMatchedGame } from '../socket/gameLogicBridge.js';
import { EVENTS } from '../socket/events.js';
import { getIO } from '../socket/index.js';
import { toUser } from '../socket/broadcast.js';

const router = Router();
const CHALLENGE_TTL_MS = 24 * 60 * 60 * 1000;

function formatChallenge(doc, creatorUsername = null) {
  return {
    id: doc._id.toString(),
    token: doc.token,
    from: doc.from.toString(),
    fromUsername: creatorUsername,
    timeControl: doc.timeControl,
    rated: Boolean(doc.rated),
    colour: doc.colour,
    acceptedGameId: doc.acceptedGameId ? doc.acceptedGameId.toString() : null,
    expiresAt: doc.expiresAt,
    createdAt: doc.createdAt,
  };
}

router.post('/', requireAuth, async (req, res) => {
  try {
    const timeControl = req.body?.timeControl ?? '3+2';
    const rated = req.body?.rated !== undefined ? Boolean(req.body.rated) : true;
    const colour = req.body?.colour ?? 'random';

    if (typeof timeControl !== 'string' || !TIME_CONTROLS[timeControl]) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `timeControl must be one of ${Object.keys(TIME_CONTROLS).join(', ')}.`,
        },
      });
    }
    if (!['random', 'w', 'b'].includes(colour)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'colour must be "random", "w", or "b".' },
      });
    }

    const token = crypto.randomBytes(12).toString('hex');
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);

    const challenge = await Challenge.create({
      from: req.auth.id,
      token,
      timeControl,
      rated,
      colour,
      expiresAt,
    });

    return res.status(201).json({
      success: true,
      data: {
        challenge: formatChallenge(challenge, req.auth.username),
      },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to create challenge.' },
    });
  }
});

router.get('/:token', async (req, res) => {
  try {
    const challenge = await Challenge.findOne({ token: req.params.token }).lean();
    if (!challenge || challenge.expiresAt <= new Date()) {
      return res.status(404).json({
        success: false,
        error: { code: 'CHALLENGE_NOT_FOUND', message: 'Challenge not found or expired.' },
      });
    }

    const creator = await User.findById(challenge.from, 'username').lean();
    return res.status(200).json({
      success: true,
      data: { challenge: formatChallenge(challenge, creator?.username ?? 'Player') },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to load challenge.' },
    });
  }
});

router.post('/:token/accept', requireAuth, async (req, res) => {
  try {
    const now = new Date();
    const existing = await Challenge.findOne({ token: req.params.token }).lean();
    if (!existing || existing.expiresAt <= now) {
      return res.status(404).json({
        success: false,
        error: { code: 'CHALLENGE_NOT_FOUND', message: 'Challenge not found or expired.' },
      });
    }

    if (existing.from.toString() === req.auth.id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'You cannot accept your own challenge.' },
      });
    }

    if (existing.acceptedGameId) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ACCEPTED', message: 'Challenge has already been accepted.' },
      });
    }

    let creatorIsWhite;
    if (existing.colour === 'w') creatorIsWhite = true;
    else if (existing.colour === 'b') creatorIsWhite = false;
    else creatorIsWhite = Math.random() < 0.5;

    const whiteId = creatorIsWhite ? existing.from.toString() : req.auth.id;
    const blackId = creatorIsWhite ? req.auth.id : existing.from.toString();

    const category = TIME_CONTROLS[existing.timeControl].category;
    const [whiteUser, blackUser] = await Promise.all([
      User.findById(whiteId, `username ratings.${category}`).lean(),
      User.findById(blackId, `username ratings.${category}`).lean(),
    ]);

    const gameDoc = await createGame({
      white: whiteId,
      black: blackId,
      timeControl: existing.timeControl,
      rated: existing.rated,
      mode: 'CHALLENGE',
      ratingBefore: {
        w: whiteUser?.ratings?.[category] ?? 1200,
        b: blackUser?.ratings?.[category] ?? 1200,
      },
      initialStatus: 'WAITING',
    });

    const claimed = await Challenge.findOneAndUpdate(
      { _id: existing._id, acceptedGameId: null, expiresAt: { $gt: now } },
      { $set: { acceptedBy: req.auth.id, acceptedGameId: gameDoc._id } },
      { returnDocument: 'after' }
    );

    if (!claimed) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ACCEPTED', message: 'Challenge has already been accepted.' },
      });
    }

    const game = toPublicGame(gameDoc);
    try {
      getIO();
      await startMatchedGame(game.id);
      toUser(whiteId, EVENTS.MATCH_FOUND, {
        gameId: game.id,
        colour: 'w',
        opponent: {
          userId: blackId,
          username: blackUser?.username ?? 'Player',
          rating: game.ratingBefore.b ?? 1200,
        },
      });
      toUser(blackId, EVENTS.MATCH_FOUND, {
        gameId: game.id,
        colour: 'b',
        opponent: {
          userId: whiteId,
          username: whiteUser?.username ?? 'Player',
          rating: game.ratingBefore.w ?? 1200,
        },
      });
    } catch {
      // If Socket.io isn't initialized (e.g. REST-only unit test), game still exists and starts on join.
    }

    return res.status(200).json({
      success: true,
      data: { gameId: game.id, game },
    });
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unable to accept challenge.' },
    });
  }
});

export default router;
