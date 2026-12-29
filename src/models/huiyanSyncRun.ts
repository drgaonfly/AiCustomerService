import mongoose, { Document, Schema } from 'mongoose';

export type HuiyanSyncStatus = 'running' | 'success' | 'failed' | 'stopped';
export type HuiyanSyncTrigger = 'schedule' | 'manual';

export interface IHuiyanSyncRun extends Document {
  trigger: HuiyanSyncTrigger;
  status: HuiyanSyncStatus;
  selectedTags: number[];
  cursorTagIndex: number;
  cursorPage: number;
  current: number;
  total: number;
  page: number;
  totalPages: number;
  saved: number;
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  batches: number;
  startedAt: Date;
  finishedAt?: Date;
  lastBatchAt?: Date;
  leaseExpiresAt?: Date;
  estimatedEndAt?: Date;
  durationMs?: number;
  error?: string;
  scheduleDate?: string;
  stopRequested?: boolean;
}

const huiyanSyncRunSchema = new Schema<IHuiyanSyncRun>(
  {
    trigger: {
      type: String,
      enum: ['schedule', 'manual'],
      default: 'manual',
      index: true,
    },
    status: {
      type: String,
      enum: ['running', 'success', 'failed', 'stopped'],
      default: 'running',
    },
    selectedTags: { type: [Number], default: [2] },
    cursorTagIndex: { type: Number, default: 0 },
    cursorPage: { type: Number, default: 1 },
    current: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    page: { type: Number, default: 1 },
    totalPages: { type: Number, default: 0 },
    saved: { type: Number, default: 0 },
    created: { type: Number, default: 0 },
    updated: { type: Number, default: 0 },
    removed: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    batches: { type: Number, default: 0 },
    startedAt: { type: Date, default: Date.now, index: true },
    finishedAt: { type: Date },
    lastBatchAt: { type: Date },
    leaseExpiresAt: { type: Date },
    estimatedEndAt: { type: Date },
    durationMs: { type: Number },
    error: { type: String },
    scheduleDate: { type: String, index: true },
    stopRequested: { type: Boolean, default: false },
  },
  { timestamps: true },
);

huiyanSyncRunSchema.index({ trigger: 1, scheduleDate: 1 });
huiyanSyncRunSchema.index(
  { status: 1 },
  {
    name: 'uniq_running_sync_run',
    unique: true,
    partialFilterExpression: { status: 'running' },
  },
);

export default mongoose.model<IHuiyanSyncRun>(
  'HuiyanSyncRun',
  huiyanSyncRunSchema,
);
