import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import User, { toPublicUser } from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
      username: user.username,
    },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function errorResponse(res, status, code, message, details) {
  return res.status(status).json({
    success: false,
    error: { code, message, ...(details ? { details } : {}) },
  });
}

router.post('/register', async (req, res) => {
  try {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    const details = {};
    if (rawUsername.length < 3 || rawUsername.length > 24) {
      details.username = 'Username must be between 3 and 24 characters.';
    }
    if (!EMAIL_RE.test(rawEmail)) {
      details.email = 'Enter a valid email address.';
    }
    if (password.length < 6) {
      details.password = 'Password must be at least 6 characters.';
    }

    if (Object.keys(details).length > 0) {
      return errorResponse(res, 400, 'VALIDATION_ERROR', 'Invalid registration details.', details);
    }

    const existing = await User.findOne({
      $or: [{ email: rawEmail }, { username: rawUsername }],
    }).lean();

    if (existing) {
      const conflictField = existing.email === rawEmail ? 'Email' : 'Username';
      return errorResponse(res, 409, 'CONFLICT', `${conflictField} is already in use.`);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      username: rawUsername,
      email: rawEmail,
      passwordHash,
      role: 'PLAYER',
    });

    const token = signAccessToken(user);
    return res.status(201).json({
      success: true,
      data: { token, user: toPublicUser(user) },
    });
  } catch (err) {
    if (err?.code === 11000) {
      return errorResponse(res, 409, 'CONFLICT', 'Email or username is already in use.');
    }
    return errorResponse(res, 500, 'INTERNAL_ERROR', 'Unable to register account.');
  }
});

router.post('/login', async (req, res) => {
  try {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!EMAIL_RE.test(rawEmail) || !password) {
      return errorResponse(res, 400, 'VALIDATION_ERROR', 'Email and password are required.');
    }

    const user = await User.findOne({ email: rawEmail }).select('+passwordHash');
    if (!user) {
      return errorResponse(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return errorResponse(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.isBanned) {
      return errorResponse(res, 403, 'ACCOUNT_BANNED', 'Account has been banned.');
    }

    const token = signAccessToken(user);
    return res.status(200).json({
      success: true,
      data: { token, user: toPublicUser(user) },
    });
  } catch {
    return errorResponse(res, 500, 'INTERNAL_ERROR', 'Unable to sign in.');
  }
});

router.get('/me', requireAuth, (req, res) => {
  return res.status(200).json({
    success: true,
    data: { user: req.user },
  });
});

export default router;
