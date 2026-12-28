import HuiyanAlbum, {
  normalizeServiceTags,
  toAlbumSortTime,
} from '../models/huiyanAlbum';
import { withHuiyanLocalMedia } from './huiyanMediaService';

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function regionPattern(value: string): RegExp | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const stripped = raw.replace(
    /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|自治州|地区|盟|省|市|区|县)$/,
    '',
  );
  const core = stripped || raw;
  return new RegExp(`^${escapeRegex(core)}`);
}

export function buildHuiyanAlbumDoc(
  it: any,
  runId: string,
  now: Date,
  priceTag?: number,
) {
  const albumId =
    it?.id !== undefined && it?.id !== null ? String(it.id).trim() : '';
  if (!albumId) return null;
  const rawTag = Number(priceTag ?? it?.priceTag);
  const tag = rawTag === 1 || rawTag === 2 ? rawTag : 2;
  return {
    albumId,
    priceTag: tag,
    province: String(it?.province ?? '').trim(),
    city: String(it?.city ?? '').trim(),
    area: String(it?.area ?? '').trim(),
    serviceTags: normalizeServiceTags(it?.serviceTags),
    isLocal: false,
    name: it?.name ? String(it.name) : '',
    ...(it?.createTime ? { createTime: String(it.createTime) } : {}),
    ...(it?.updateTime ? { updateTime: String(it.updateTime) } : {}),
    sortTime: toAlbumSortTime(it),
    raw: it,
    lastSeenAt: now,
    syncedAt: now,
    lastSyncRunId: runId,
  };
}

export function matchesPriceTag(it: any, tag: number): boolean {
  const raw = it?.priceTag;
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return tag === 2;
  }
  return Number(raw) === tag;
}

export async function findDaQuanAlbumsForAi(scope: {
  province?: string;
  city?: string;
  area?: string;
}): Promise<any[]> {
  const filter: any = { priceTag: 2 };
  const province = regionPattern(scope.province || '');
  const city = regionPattern(scope.city || '');
  const area = regionPattern(scope.area || '');
  if (province) filter.province = province;
  if (city) filter.city = city;
  if (area) filter.area = area;

  const docs = await HuiyanAlbum.find(filter)
    .sort({ sortTime: -1, _id: -1 })
    .lean();
  return docs
    .map((d: any) => withHuiyanLocalMedia(d.raw, d.localMedia))
    .filter(Boolean);
}

export async function queryMiniAppAlbums(input: any): Promise<{
  items: any[];
  total: number;
  pages: number;
}> {
  const str = (v: any) => String(v ?? '').trim();
  const size = Math.min(Math.max(Number(input?.page?.size) || 12, 1), 50);
  const current = Math.max(Number(input?.page?.current) || 1, 1);
  const province = str(input?.province);
  const city = str(input?.city);
  const area = str(input?.area);
  const keyword = str(input?.keyword);

  const filter: any = { priceTag: 2 };
  const provinceRe = regionPattern(province);
  if (provinceRe) filter.province = provinceRe;

  const cityRe = regionPattern(city);
  const areaRe = regionPattern(area);
  if (cityRe && areaRe) {
    filter.city = cityRe;
    filter.area = areaRe;
  } else if (cityRe) {
    filter.$or = [{ city: cityRe }, { area: cityRe }];
  } else if (areaRe) {
    filter.area = areaRe;
  }

  if (keyword) {
    const stripped = keyword.replace(/^[Tt]\s*/, '');
    const ids = Array.from(new Set([keyword, stripped].filter(Boolean)));
    filter.albumId = { $in: ids };
  }

  const total = await HuiyanAlbum.countDocuments(filter);
  const pages = Math.max(1, Math.ceil(total / size));
  if (total === 0 || current > pages) {
    return { items: [], total, pages };
  }

  const docs = await HuiyanAlbum.find(filter)
    .sort({ sortTime: -1, _id: -1 })
    .skip((current - 1) * size)
    .limit(size)
    .lean();
  return {
    items: docs
      .map((d: any) => withHuiyanLocalMedia(d.raw, d.localMedia))
      .filter(Boolean),
    total,
    pages,
  };
}
