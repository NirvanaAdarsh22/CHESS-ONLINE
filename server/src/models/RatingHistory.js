import mongoose from 'mongoose';
import { TIME_CATEGORIES } from './Game.js';

const ratingHistorySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: TIME_CATEGORIES,
      required: true,
    },
    rating: {
      type: Number,
      required: true,
    },
    gameId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Game',
      required: true,
      index: true,
    },
    at: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    collection: 'ratinghistory',
  }
);

ratingHistorySchema.index({ gameId: 1, userId: 1 }, { unique: true });
ratingHistorySchema.index({ userId: 1, category: 1, at: -1 });

export const RatingHistory =
  mongoose.models.RatingHistory ||
  mongoose.model('RatingHistory', ratingHistorySchema);

export default RatingHistory;
