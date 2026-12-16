import mongoose, { Document, Schema } from 'mongoose';

export interface IBotChatMessage extends Document {
  bot?: mongoose.Schema.Types.ObjectId;
  botUser?: mongoose.Schema.Types.ObjectId;
  telegramUserId: string;
  userName?: string;
  firstName?: string;
  lastName?: string;
  botName?: string;
  botUserName?: string;
  direction: 'user' | 'bot';
  kind: string;
  content: string;
  createdAt: Date;
}

const botChatMessageSchema = new Schema<IBotChatMessage>(
  {
    bot: { type: mongoose.Schema.Types.ObjectId, ref: 'Bot' },
    botUser: { type: mongoose.Schema.Types.ObjectId, ref: 'BotUser' },
    telegramUserId: { type: String, required: true, index: true },
    userName: { type: String, trim: true },
    firstName: { type: String, trim: true },
    lastName: { type: String, trim: true },
    botName: { type: String, trim: true },
    botUserName: { type: String, trim: true },
    direction: {
      type: String,
      enum: ['user', 'bot'],
      required: true,
    },
    kind: { type: String, default: 'text' },
    content: { type: String, required: true },
  },
  { timestamps: true },
);

botChatMessageSchema.index({ telegramUserId: 1, createdAt: -1 });
botChatMessageSchema.index({ createdAt: -1 });

export default mongoose.model<IBotChatMessage>(
  'BotChatMessage',
  botChatMessageSchema,
);
