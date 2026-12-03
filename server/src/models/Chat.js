import mongoose from 'mongoose';

const chatMessageSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    username: {
      type: String,
      default: 'Player',
    },
    text: {
      type: String,
      required: true,
      maxlength: 300,
    },
    at: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: false }
);

const chatSchema = new mongoose.Schema({
  gameId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Game',
    required: true,
    unique: true,
    index: true,
  },
  messages: {
    type: [chatMessageSchema],
    default: [],
  },
});

export const Chat = mongoose.models.Chat || mongoose.model('Chat', chatSchema);
export default Chat;
