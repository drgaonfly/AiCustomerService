import mongoose, { Document, Schema } from 'mongoose';

export type MediaCompressRunStatus = 'running' | 'success' | 'failed';
export type MediaCompressRunTrigger = 'manual';

export interface IHuiyanMediaCompressRun extends Document {
  trigger: MediaCompressRunTrigger;
  status: MediaCompressRunStatus;
  total: number;
  current: number;
  compressed: number;
  skipped: number;
  failed: number;
  savedBytes: number;
  startedAt: Date;
  finishedAt?: Date;
  durationMs?: number;
  error?: string;
}

const huiyanMediaCompressRunSchema = new Schema<IHuiyanMediaCompressRun>(
  {
    trigger: {
      type: String,
      enum: ['manual'],
      default: 'manual',
    },
    status: {
      type: String,
      enum: ['running', 'success', 'failed'],
      default: 'running',
    },
    total: { type: Number, default: 0 },
    current: { type: Number, default: 0 },
    compressed: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    savedBytes: { type: Number, default: 0 },
    startedAt: { type: Date, default: Date.now, index: true },
    finishedAt: { type: Date },
    durationMs: { type: Number },
    error: { type: String },
  },
  { timestamps: true },
);

huiyanMediaCompressRunSchema.index(
  { status: 1 },
  {
    name: 'uniq_running_media_compress_run',
    unique: true,
    partialFilterExpression: { status: 'running' },
  },
);

export default mongoose.model<IHuiyanMediaCompressRun>(
  'HuiyanMediaCompressRun',
  huiyanMediaCompressRunSchema,
);
