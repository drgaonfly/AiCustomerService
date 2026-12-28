import mongoose, { Document, Schema } from 'mongoose';

export interface IHuiyanMediaCompressSetting extends Document {
  key: string;
  enabled: boolean;
  dailyTime: string;
  updatedAt?: Date;
}

const huiyanMediaCompressSettingSchema =
  new Schema<IHuiyanMediaCompressSetting>(
    {
      key: { type: String, required: true, unique: true, default: 'default' },
      enabled: { type: Boolean, default: true },
      dailyTime: { type: String, default: '04:00' },
    },
    { timestamps: true },
  );

export default mongoose.model<IHuiyanMediaCompressSetting>(
  'HuiyanMediaCompressSetting',
  huiyanMediaCompressSettingSchema,
);
