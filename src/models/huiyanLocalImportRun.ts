import mongoose, { Document, Schema } from 'mongoose';

export interface ILocalImportRegion {
  province: string;
  city: string;
  count: number;
  beforeDedupe?: number;
}

export interface IHuiyanLocalImportRun extends Document {
  account: string;
  file: string;
  status: 'success' | 'failed';
  priceTag: number;
  windowMinutes: number;
  noteCount: number;
  mediaDone: number;
  mediaTotal: number;
  mediaFailed: number;
  regions: ILocalImportRegion[];
  startedAt: Date;
  finishedAt?: Date;
  durationMs?: number;
  error?: string;
}

const localImportRegionSchema = new Schema<ILocalImportRegion>(
  {
    province: { type: String, default: '' },
    city: { type: String, default: '' },
    count: { type: Number, default: 0 },
    beforeDedupe: { type: Number },
  },
  { _id: false },
);

const huiyanLocalImportRunSchema = new Schema<IHuiyanLocalImportRun>(
  {
    account: { type: String, default: '' },
    file: { type: String, default: '' },
    status: {
      type: String,
      enum: ['success', 'failed'],
      default: 'success',
    },
    priceTag: { type: Number, default: 2 },
    windowMinutes: { type: Number, default: 0 },
    noteCount: { type: Number, default: 0 },
    mediaDone: { type: Number, default: 0 },
    mediaTotal: { type: Number, default: 0 },
    mediaFailed: { type: Number, default: 0 },
    regions: { type: [localImportRegionSchema], default: [] },
    startedAt: { type: Date, default: Date.now, index: true },
    finishedAt: { type: Date },
    durationMs: { type: Number },
    error: { type: String },
  },
  { timestamps: true },
);

huiyanLocalImportRunSchema.index({ startedAt: -1 });

export default mongoose.model<IHuiyanLocalImportRun>(
  'HuiyanLocalImportRun',
  huiyanLocalImportRunSchema,
);
