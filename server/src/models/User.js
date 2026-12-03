import mongoose from 'mongoose';

const categoryStatsSchema = new mongoose.Schema(
  {
    wins: { type: Number, default: 0, min: 0 },
    losses: { type: Number, default: 0, min: 0 },
    draws: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 3,
      maxlength: 24,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ['PLAYER', 'ADMIN'],
      default: 'PLAYER',
      required: true,
    },
    ratings: {
      bullet: { type: Number, default: 1200 },
      blitz: { type: Number, default: 1200 },
      rapid: { type: Number, default: 1200 },
    },
    stats: {
      bullet: { type: categoryStatsSchema, default: () => ({}) },
      blitz: { type: categoryStatsSchema, default: () => ({}) },
      rapid: { type: categoryStatsSchema, default: () => ({}) },
      vsAI: { type: categoryStatsSchema, default: () => ({}) },
    },
    isBanned: {
      type: Boolean,
      default: false,
    },
    flagged: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

export function toPublicUser(user) {
  if (!user) return null;
  const doc = typeof user.toObject === 'function' ? user.toObject() : user;
  return {
    id: doc._id.toString(),
    username: doc.username,
    email: doc.email,
    role: doc.role,
    ratings: {
      bullet: doc.ratings?.bullet ?? 1200,
      blitz: doc.ratings?.blitz ?? 1200,
      rapid: doc.ratings?.rapid ?? 1200,
    },
    stats: {
      bullet: {
        wins: doc.stats?.bullet?.wins ?? 0,
        losses: doc.stats?.bullet?.losses ?? 0,
        draws: doc.stats?.bullet?.draws ?? 0,
      },
      blitz: {
        wins: doc.stats?.blitz?.wins ?? 0,
        losses: doc.stats?.blitz?.losses ?? 0,
        draws: doc.stats?.blitz?.draws ?? 0,
      },
      rapid: {
        wins: doc.stats?.rapid?.wins ?? 0,
        losses: doc.stats?.rapid?.losses ?? 0,
        draws: doc.stats?.rapid?.draws ?? 0,
      },
      vsAI: {
        wins: doc.stats?.vsAI?.wins ?? 0,
        losses: doc.stats?.vsAI?.losses ?? 0,
        draws: doc.stats?.vsAI?.draws ?? 0,
      },
    },
    createdAt: doc.createdAt ?? null,
  };
}

export const User = mongoose.models.User || mongoose.model('User', userSchema);
export default User;
