import mongoose, { Document, Schema } from 'mongoose';

export type MediaCompressStatus = 'compressed' | 'skipped' | 'failed';

export interface IHuiyanMediaCompressRecord extends Document {
  path: string;
  kind: 'image' | 'video';
  size: number;
  mtimeMs: number;
  status: MediaCompressStatus;
  savedBytes: number;
  width?: number;
  height?: number;
  error?: string;
  checkedAt: Date;
}

const huiyanMediaCompressSchema = new Schema<IHuiyanMediaCompressRecord>(
  {
    path: { type: String, required: true, unique: true, index: true },
    kind: { type: String, enum: ['image', 'video'], required: true },
    size: { type: Number, default: 0 },
    mtimeMs: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['compressed', 'skipped', 'failed'],
      default: 'skipped',
      index: true,
    },
    savedBytes: { type: Number, default: 0 },
    width: { type: Number },
    height: { type: Number },
    error: { type: String, default: '' },
    checkedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

export default mongoose.model<IHuiyanMediaCompressRecord>(
  'HuiyanMediaCompress',
  huiyanMediaCompressSchema,
);
