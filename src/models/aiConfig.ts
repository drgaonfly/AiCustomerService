import mongoose, { Document, Schema } from 'mongoose';

export interface IAiConfig extends Document {
  key: string;
  enabled: boolean;
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
  aiModel?: string;
  knowledge?: string;
  supportUsername?: string;
  basePrice?: string;
  updatedAt?: Date;
}

const aiConfigSchema = new Schema<IAiConfig>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    enabled: { type: Boolean, default: true },
    provider: { type: String, trim: true, default: 'openai' },
    apiKey: { type: String, trim: true },
    baseUrl: { type: String, trim: true },
    aiModel: { type: String, trim: true },
    knowledge: { type: String },
    supportUsername: { type: String, trim: true },
    basePrice: { type: String, trim: true },
  },
  { timestamps: true },
);

export default mongoose.model<IAiConfig>('AiConfig', aiConfigSchema);
