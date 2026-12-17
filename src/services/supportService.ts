import AiConfig from '../models/aiConfig';

export function toSupportUrl(raw: unknown): string {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  const handle = v
    .replace(/^@+/, '')
    .replace(/^(?:t\.me|telegram\.me)\//i, '')
    .replace(/^@+/, '')
    .trim();
  return handle ? `https://t.me/${handle}` : '';
}

export async function getSupportUrl(raw?: unknown): Promise<string> {
  if (raw !== undefined) {
    const v = String(raw ?? '').trim();
    if (v) return toSupportUrl(v);
  }
  try {
    const db: any = await AiConfig.findOne({ key: 'default' }).lean();
    return toSupportUrl(db?.supportUsername);
  } catch {
    return '';
  }
}

export function formatBasePrice(raw: unknown): string {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^[¥￥]/.test(v)) return v;
  if (
    /^\d+(?:\.\d+)?$/.test(v) ||
    /^\d+(?:\.\d+)?\s*[-~～至到]\s*\d+(?:\.\d+)?$/.test(v)
  ) {
    return `¥${v}`;
  }
  return v;
}

export async function getBasePriceText(): Promise<string> {
  try {
    const db: any = await AiConfig.findOne({ key: 'default' }).lean();
    return formatBasePrice(db?.basePrice);
  } catch {
    return '';
  }
}
