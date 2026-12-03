import mongoose from 'mongoose';

export const ANALYSIS_STATUSES = ['processing', 'completed', 'failed'];
export const CLASSIFICATION_LABELS = [
  'Best',
  'Excellent',
  'Good',
  'Inaccuracy',
  'Mistake',
  'Blunder',
];

const evalEntrySchema = new mongoose.Schema(
  {
    ply: { type: Number, required: true, min: 0 },
    cp: {
      type: Number,
      default: null,
      validate: {
        validator(val) {
          return val === null || Number.isFinite(val);
        },
        message: 'cp must be a finite number or null.',
      },
    },
    mate: {
      type: Number,
      default: null,
      validate: {
        validator(val) {
          return val === null || Number.isInteger(val);
        },
        message: 'mate must be an integer or null.',
      },
    },
    bestUci: { type: String, default: null, trim: true },
    pv: {
      type: [String],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.every((m) => typeof m === 'string' && m.length > 0);
        },
        message: 'pv must be an array of UCI move strings.',
      },
    },
  },
  { _id: false },
);

evalEntrySchema.pre('validate', function validateScorePresent() {
  if (this.cp === null && this.mate === null) {
    this.invalidate('cp', 'Each eval entry must include either cp or mate.');
  }
});

const classificationEntrySchema = new mongoose.Schema(
  {
    ply: { type: Number, required: true, min: 1 },
    mover: { type: String, enum: ['w', 'b'], required: true },
    playedMove: { type: String, default: null, trim: true },
    bestMove: { type: String, default: null, trim: true },
    loss: { type: Number, required: true, min: 0 },
    classification: { type: String, enum: CLASSIFICATION_LABELS, required: true },
    symbol: { type: String, default: '' },
    moveAcc: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false },
);

const accuracySchema = new mongoose.Schema(
  {
    w: { type: Number, min: 0, max: 100, default: null },
    b: { type: Number, min: 0, max: 100, default: null },
  },
  { _id: false },
);

const analysisSchema = new mongoose.Schema(
  {
    gameId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Game',
      required: true,
      unique: true,
    },
    status: {
      type: String,
      enum: ANALYSIS_STATUSES,
      required: true,
      default: 'completed',
    },
    depth: {
      type: Number,
      required: true,
      min: 1,
      max: 24,
      validate: {
        validator: Number.isInteger,
        message: 'depth must be an integer between 1 and 24.',
      },
    },
    evals: {
      type: [evalEntrySchema],
      default: [],
      validate: {
        validator(entries) {
          return entries.every((entry) => entry.cp !== null || entry.mate !== null);
        },
        message: 'Each eval entry must include either cp or mate.',
      },
    },
    classifications: {
      type: [classificationEntrySchema],
      default: [],
    },
    accuracy: {
      type: accuracySchema,
      default: () => ({ w: null, b: null }),
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    error: {
      type: String,
      default: null,
    },
  },
  {
    collection: 'analyses',
    timestamps: true,
  },
);

analysisSchema.index({ status: 1, createdAt: -1 });

export const Analysis = mongoose.models.Analysis || mongoose.model('Analysis', analysisSchema);
export default Analysis;
