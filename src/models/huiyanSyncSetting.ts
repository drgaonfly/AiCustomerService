import mongoose, { Document, Schema } from 'mongoose';

export const HUIYAN_PRICE_TAG_OPTIONS = [
  { value: 2, label: '大圈' },
  { value: 1, label: '中圈' },
] as const;

export const HUIYAN_ALLOWED_PRICE_TAGS = HUIYAN_PRICE_TAG_OPTIONS.map(
  (item) => item.value,
) as number[];

export function parsePriceTags(input: any): number[] {
  const list = Array.isArray(input) ? input : [];
  const set = new Set(
    list
      .map((v) => Number(v))
      .filter((v) => HUIYAN_ALLOWED_PRICE_TAGS.includes(v)),
  );
  return HUIYAN_PRICE_TAG_OPTIONS.map((item) => item.value).filter((v) =>
    set.has(v),
  );
}

export function normalizePriceTags(input: any): number[] {
  const tags = parsePriceTags(input);
  return tags.length ? tags : [2];
}

export interface IHuiyanSyncSetting extends Document {
  key: string;
  enabled: boolean;
  dailyTime: string;
  batchSize: number;
  intervalMs: number;
  priceTags: number[];
  huiyanUsername: string;
  huiyanPassword: string;
  updatedAt?: Date;
}

const huiyanSyncSettingSchema = new Schema<IHuiyanSyncSetting>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    enabled: { type: Boolean, default: true },
    dailyTime: { type: String, default: '03:00' },
    batchSize: { type: Number, default: 20 },
    intervalMs: { type: Number, default: 3000 },
    priceTags: { type: [Number], default: [2] },
    huiyanUsername: { type: String, default: '' },
    huiyanPassword: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model<IHuiyanSyncSetting>(
  'HuiyanSyncSetting',
  huiyanSyncSettingSchema,
);
