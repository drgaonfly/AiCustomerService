import HuiyanAlbum from '../models/huiyanAlbum';
import HuiyanSyncRun from '../models/huiyanSyncRun';
import { HUIYAN_PRICE_TAG_OPTIONS } from '../models/huiyanSyncSetting';
import { CHINA_PROVINCE_CITIES } from '../constants/chinaRegions';
import { runView } from './huiyanSyncService';

function ratioOf(count: number, total: number) {
  return total > 0 ? count / total : 0;
}

function normalizeRegionName(value: any) {
  return String(value || '').trim() || '未知';
}

function provinceKey(value: any) {
  return String(value || '')
    .trim()
    .replace(
      /(壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/,
      '',
    );
}

function cityKey(value: any) {
  return String(value || '')
    .trim()
    .replace(/(市|盟|地区|自治州|州)$/, '');
}

interface ProvinceMeta {
  province: string;
  order: number;
  cities: string[];
  cityKeys: string[];
}

const PROVINCE_METAS: ProvinceMeta[] = CHINA_PROVINCE_CITIES.map(
  (item, index) => ({
    province: item.province,
    order: index,
    cities: item.cities,
    cityKeys: item.cities.map(cityKey),
  }),
);
const PROVINCE_META_BY_KEY = new Map(
  PROVINCE_METAS.map((meta) => [provinceKey(meta.province), meta]),
);

function buildProvinceRows(counts: Map<string, number>, total: number) {
  const rows = PROVINCE_METAS.map((meta) => ({
    province: meta.province,
    count: 0,
    order: meta.order,
  }));
  const rowByKey = new Map(rows.map((row) => [provinceKey(row.province), row]));
  const extras = new Map<
    string,
    { province: string; count: number; order: number }
  >();
  let extraOrder = rows.length;
  for (const [rawProvince, count] of counts) {
    if (!count) continue;
    const matched = rowByKey.get(provinceKey(rawProvince));
    if (matched) {
      matched.count += count;
      continue;
    }
    const name = normalizeRegionName(rawProvince);
    const existing = extras.get(name);
    if (existing) existing.count += count;
    else {
      extras.set(name, { province: name, count, order: extraOrder++ });
    }
  }
  return [...rows, ...extras.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .map(({ province, count }) => ({
      province,
      count,
      ratio: ratioOf(count, total),
    }));
}

function matchCityIndex(meta: ProvinceMeta, rawCity: any) {
  const key = cityKey(rawCity);
  if (!key || key === '未知') return -1;
  const exact = meta.cityKeys.indexOf(key);
  if (exact >= 0) return exact;
  return meta.cityKeys.findIndex((item) => item && key.startsWith(item));
}

function buildCitiesMap(rows: any[]) {
  const result: Record<
    string,
    Array<{ city: string; count: number; order: number }>
  > = {};
  for (const meta of PROVINCE_METAS) {
    result[meta.province] = meta.cities.map((city, index) => ({
      city,
      count: 0,
      order: index,
    }));
  }
  const extraCities = new Map<
    string,
    { city: string; count: number; order: number }
  >();
  let extraOrder = 1000;
  for (const row of rows) {
    const rawProvince = row?._id?.province;
    const rawCity = row?._id?.city;
    const count = Number(row?.count) || 0;
    const meta = PROVINCE_META_BY_KEY.get(provinceKey(rawProvince));
    let provinceName: string;
    let list: Array<{ city: string; count: number; order: number }>;
    if (meta) {
      provinceName = meta.province;
      list = result[provinceName];
      const idx = matchCityIndex(meta, rawCity);
      if (idx >= 0) {
        list[idx].count += count;
        continue;
      }
    } else {
      provinceName = normalizeRegionName(rawProvince);
      if (!result[provinceName]) result[provinceName] = [];
      list = result[provinceName];
    }
    const cityName = normalizeRegionName(rawCity);
    const extraKey = `${provinceName}\u0000${cityName}`;
    let entry = extraCities.get(extraKey);
    if (!entry) {
      entry = { city: cityName, count: 0, order: extraOrder++ };
      extraCities.set(extraKey, entry);
      list.push(entry);
    }
    entry.count += count;
  }
  const mapped: Record<string, Array<{ city: string; count: number }>> = {};
  for (const [province, list] of Object.entries(result)) {
    list.sort((a, b) => b.count - a.count || a.order - b.order);
    mapped[province] = list.map(({ city, count }) => ({ city, count }));
  }
  return mapped;
}

function withChangeRatios(run: any) {
  const view = runView(run);
  const created = Number(view.created) || 0;
  const updated = Number(view.updated) || 0;
  const removed = Number(view.removed) || 0;
  const changeTotal = created + updated + removed;
  return {
    ...view,
    changeTotal,
    ratios: {
      created: ratioOf(created, changeTotal),
      updated: ratioOf(updated, changeTotal),
      removed: ratioOf(removed, changeTotal),
    },
  };
}

export async function getHuiyanAnalytics() {
  const [
    total,
    priceTagAgg,
    provinceAgg,
    provinceByTagAgg,
    cityAgg,
    cityByTagAgg,
    cityDistinct,
    runDocs,
    latestAlbum,
  ] = await Promise.all([
    HuiyanAlbum.countDocuments({}),
    HuiyanAlbum.aggregate([
      { $group: { _id: '$priceTag', count: { $sum: 1 } } },
    ]),
    HuiyanAlbum.aggregate([
      { $group: { _id: '$province', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    HuiyanAlbum.aggregate([
      { $match: { priceTag: { $in: [1, 2] } } },
      {
        $group: {
          _id: { priceTag: '$priceTag', province: '$province' },
          count: { $sum: 1 },
        },
      },
    ]),
    HuiyanAlbum.aggregate([
      {
        $group: {
          _id: { province: '$province', city: '$city' },
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
    ]),
    HuiyanAlbum.aggregate([
      { $match: { priceTag: { $in: [1, 2] } } },
      {
        $group: {
          _id: {
            priceTag: '$priceTag',
            province: '$province',
            city: '$city',
          },
          count: { $sum: 1 },
        },
      },
    ]),
    HuiyanAlbum.distinct('city'),
    HuiyanSyncRun.find({}).sort({ startedAt: -1 }).limit(20).lean(),
    HuiyanAlbum.findOne({}).sort({ syncedAt: -1 }).select('syncedAt').lean(),
  ]);

  const priceTagCountMap = new Map<number, number>();
  for (const row of priceTagAgg as any[]) {
    priceTagCountMap.set(Number(row._id), Number(row.count) || 0);
  }
  const priceTags = HUIYAN_PRICE_TAG_OPTIONS.map((opt) => {
    const count = priceTagCountMap.get(opt.value) || 0;
    return {
      priceTag: opt.value,
      label: opt.label,
      count,
      ratio: ratioOf(count, total),
    };
  });

  const provinceCounts = new Map<string, number>();
  for (const row of provinceAgg as any[]) {
    const province = normalizeRegionName(row._id);
    provinceCounts.set(province, Number(row.count) || 0);
  }
  const provinces = buildProvinceRows(provinceCounts, total);

  const tagTotals = new Map<number, number>();
  const tagProvinceCounts = new Map<number, Map<string, number>>();
  for (const row of provinceByTagAgg as any[]) {
    const tag = Number(row?._id?.priceTag);
    if (tag !== 1 && tag !== 2) continue;
    const count = Number(row.count) || 0;
    const province = String(row?._id?.province || '').trim() || '未知';
    tagTotals.set(tag, (tagTotals.get(tag) || 0) + count);
    if (!tagProvinceCounts.has(tag)) tagProvinceCounts.set(tag, new Map());
    const map = tagProvinceCounts.get(tag)!;
    map.set(province, (map.get(province) || 0) + count);
  }
  const provincesByTag: Record<string, any[]> = {};
  for (const tag of [2, 1]) {
    const tagTotal = tagTotals.get(tag) || 0;
    const map = tagProvinceCounts.get(tag) || new Map();
    provincesByTag[String(tag)] = buildProvinceRows(map, tagTotal);
  }

  const citiesByProvince = buildCitiesMap(cityAgg as any[]);
  const citiesByProvinceByTag: Record<
    string,
    Record<string, Array<{ city: string; count: number }>>
  > = {};
  for (const tag of [2, 1]) {
    const tagRows = (cityByTagAgg as any[]).filter(
      (row) => Number(row?._id?.priceTag) === tag,
    );
    citiesByProvinceByTag[String(tag)] = buildCitiesMap(tagRows);
  }

  const recentRuns = (runDocs as any[]).map(withChangeRatios);
  const latestRun =
    recentRuns.find((r) => r.status === 'success' || r.status === 'stopped') ||
    recentRuns[0] ||
    null;

  return {
    overview: {
      total,
      provinceCount: provinces.filter(
        (p) => p.count > 0 && p.province !== '未知',
      ).length,
      cityCount: (cityDistinct as any[]).filter((v) => String(v || '').trim())
        .length,
      lastSyncedAt: (latestAlbum as any)?.syncedAt || null,
      priceTags,
    },
    latestRun,
    recentRuns,
    provinces,
    provincesByTag,
    citiesByProvince,
    citiesByProvinceByTag,
  };
}
