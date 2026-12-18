import mongoose, { Document } from 'mongoose';
import { IBot } from './bot';

export interface IPrivateKnowledge extends Document {
  bot: mongoose.Schema.Types.ObjectId | IBot;
  content: string;
  updatedAt?: Date;
}

const privateKnowledgeSchema = new mongoose.Schema<IPrivateKnowledge>(
  {
    bot: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bot',
      required: true,
      unique: true,
    },
    content: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model<IPrivateKnowledge>(
  'PrivateKnowledge',
  privateKnowledgeSchema,
);
