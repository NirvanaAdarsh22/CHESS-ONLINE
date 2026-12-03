import bcrypt from 'bcryptjs';
import { Chess } from 'chess.js';
import mongoose from 'mongoose';
import '../src/config/env.js';
import { connectDB } from '../src/config/db.js';
import User from '../src/models/User.js';
import Game from '../src/models/Game.js';
import RatingHistory from '../src/models/RatingHistory.js';
import { TIME_CONTROLS } from '../src/services/game.service.js';
import { applyGameRatings } from '../src/services/rating.service.js';

const DEMO_USERS = [
  { username: 'Admin', email: 'admin@demo.com', pass: 'Admin@123', role: 'ADMIN', ratings: { bullet: 1350, blitz: 1420, rapid: 1400 } },
  { username: 'Riya', email: 'riya@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1210, blitz: 1200, rapid: 1240 } },
  { username: 'Kabir', email: 'kabir@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1240, blitz: 1260, rapid: 1290 } },
  { username: 'Aarav', email: 'aarav@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1410, blitz: 1480, rapid: 1450 } },
  { username: 'Meera', email: 'meera@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1120, blitz: 1150, rapid: 1180 } },
  { username: 'Vikram', email: 'vikram@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1520, blitz: 1560, rapid: 1510 } },
  { username: 'Zoya', email: 'zoya@demo.com', pass: 'Player@123', role: 'PLAYER', ratings: { bullet: 1300, blitz: 1320, rapid: 1340 } },
];

const SAMPLE_LINES = [
  { moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'], result: '0-1', endReason: 'CHECKMATE' },
  { moves: ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'], result: '1-0', endReason: 'CHECKMATE' },
  { moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'], result: '½-½', endReason: 'AGREEMENT' },
  { moves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6'], result: '1-0', endReason: 'RESIGN' },
];

function playUciMoves(uciList, baseMs) {
  const chess = new Chess();
  const moves = [];
  for (const uci of uciList) {
    const m = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4, 5) || undefined,
    });
    moves.push({
      san: m.san,
      uci,
      fen: chess.fen(),
      by: m.color,
      timeLeftMs: Math.max(5000, baseMs - moves.length * 2500),
      at: new Date(),
    });
  }
  return { moves, fen: chess.fen(), turn: chess.turn() };
}

async function runSeed() {
  await connectDB();

  const usersByEmail = new Map();
  for (const spec of DEMO_USERS) {
    let user = await User.findOne({ email: spec.email });
    if (!user) {
      const passwordHash = await bcrypt.hash(spec.pass, 10);
      user = await User.create({
        username: spec.username,
        email: spec.email,
        passwordHash,
        role: spec.role,
        ratings: spec.ratings,
      });
    }
    usersByEmail.set(spec.email, user);
  }

  const players = [...usersByEmail.values()].filter((u) => u.role === 'PLAYER');
  const existingGames = await Game.countDocuments({ status: 'FINISHED' });
  if (existingGames < 20) {
    const tcKeys = Object.keys(TIME_CONTROLS);
    const needed = 20 - existingGames;
    for (let i = 0; i < needed; i += 1) {
      const white = players[i % players.length];
      const black = players[(i + 1) % players.length];
      const tcKey = tcKeys[i % tcKeys.length];
      const tc = TIME_CONTROLS[tcKey];
      const line = SAMPLE_LINES[i % SAMPLE_LINES.length];
      const played = playUciMoves(line.moves, tc.baseMs);
      const startedAt = new Date(Date.now() - (needed - i) * 3600_000);
      const endedAt = new Date(startedAt.getTime() + 120_000);

      const game = await Game.create({
        white: white._id,
        black: black._id,
        timeControl: tc,
        rated: true,
        mode: 'MATCHMAKING',
        status: 'FINISHED',
        moves: played.moves,
        fen: played.fen,
        turn: played.turn,
        clocks: { wMs: tc.baseMs - 10_000, bMs: tc.baseMs - 12_000, lastMoveAt: endedAt },
        result: line.result,
        endReason: line.endReason,
        ratingBefore: {
          w: white.ratings[tc.category],
          b: black.ratings[tc.category],
        },
        startedAt,
        endedAt,
      });

      await applyGameRatings(game._id);
    }
  }

  const totalUsers = await User.countDocuments({});
  const totalGames = await Game.countDocuments({});
  const totalHistory = await RatingHistory.countDocuments({});
  console.log(`[seed] users=${totalUsers}, games=${totalGames}, ratingHistory=${totalHistory}`);
  await mongoose.disconnect();
}

runSeed().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});
