import mongoose, { Document, Schema } from 'mongoose';

export interface IHuiyanAlbum extends Document {
  albumId: string;
  priceTag: number;
  province: string;
  city: string;
  area: string;
  serviceTags: string[];
  isLocal: boolean;
  name?: string;
  createTime?: string;
  receivedTime?: string;
  updateTime?: string;
  sortTime: Date;
  raw: any;
  localMedia?: {
    images: string[];
    videos: string[];
  };
  firstSeenAt: Date;
  lastSeenAt: Date;
  syncedAt: Date;
  lastSyncRunId: string;
}

const huiyanAlbumSchema = new Schema<IHuiyanAlbum>(
  {
    albumId: { type: String, required: true, unique: true, index: true },
    priceTag: { type: Number, default: 2, index: true },
    province: { type: String, default: '', index: true },
    city: { type: String, default: '', index: true },
    area: { type: String, default: '', index: true },
    serviceTags: { type: [String], default: [], index: true },
    isLocal: { type: Boolean, default: false, index: true },
    name: { type: String, default: '' },
    createTime: { type: String },
    receivedTime: { type: String, default: '' },
    updateTime: { type: String },
    sortTime: { type: Date, default: () => new Date(0), index: true },
    raw: { type: Schema.Types.Mixed, required: true },
    localMedia: {
      images: { type: [String], default: [] },
      videos: { type: [String], default: [] },
    },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    syncedAt: { type: Date, default: Date.now },
    lastSyncRunId: { type: String, default: '', index: true },
  },
  { timestamps: true },
);

huiyanAlbumSchema.index({
  priceTag: 1,
  province: 1,
  city: 1,
  area: 1,
  sortTime: -1,
});
huiyanAlbumSchema.index({ priceTag: 1, sortTime: -1 });

export function normalizeServiceTags(raw: any): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,，、/|]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

export function toAlbumSortTime(it: any): Date {
  const s = it?.createTime || it?.updateTime;
  const t = s ? Date.parse(String(s).replace(' ', 'T')) : NaN;
  return Number.isFinite(t) ? new Date(t) : new Date(0);
}

export default mongoose.model<IHuiyanAlbum>('HuiyanAlbum', huiyanAlbumSchema);
