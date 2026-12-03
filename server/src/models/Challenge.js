import mongoose from 'mongoose';

const challengeSchema = new mongoose.Schema(
  {
    from: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    to: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    token: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    timeControl: {
      type: String,
      enum: ['1+0', '3+2', '5+0', '10+0'],
      required: true,
    },
    rated: {
      type: Boolean,
      default: true,
      required: true,
    },
    colour: {
      type: String,
      enum: ['random', 'w', 'b'],
      default: 'random',
      required: true,
    },
    acceptedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    acceptedGameId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Game',
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

challengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Challenge =
  mongoose.models.Challenge || mongoose.model('Challenge', challengeSchema);

export default Challenge;
