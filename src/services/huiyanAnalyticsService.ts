import HuiyanAlbum from '../models/huiyanAlbum';
import HuiyanSyncRun from '../models/huiyanSyncRun';
import HuiyanLocalImportRun from '../models/huiyanLocalImportRun';
import { HUIYAN_PRICE_TAG_OPTIONS } from '../models/huiyanSyncSetting';
import { CHINA_PROVINCE_CITIES } from '../constants/chinaRegions';
import { runView } from './huiyanSyncService';

type SourceKey = 'scraper' | 'local';
const SOURCE_KEYS: SourceKey[] = ['scraper', 'local'];

function sourceKey(local: any): SourceKey {
  return local === true ? 'local' : 'scraper';
}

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

function mergeCountMaps<K>(...maps: Map<K, number>[]) {
  const out = new Map<K, number>();
  for (const map of maps) {
    for (const [key, value] of map) {
      out.set(key, (out.get(key) || 0) + value);
    }
  }
  return out;
}

function countCoveredProvinces(
  rows: Array<{ province: string; count: number }>,
) {
  return rows.filter((p) => p.count > 0 && p.province !== '未知').length;
}

function countDistinctCities(rows: any[]) {
  const set = new Set<string>();
  for (const row of rows) {
    const city = String(row?._id?.city || '').trim();
    if (city) set.add(city);
  }
  return set.size;
}

function buildPriceTags(countMap: Map<number, number>, total: number) {
  return HUIYAN_PRICE_TAG_OPTIONS.map((opt) => {
    const count = countMap.get(opt.value) || 0;
    return {
      priceTag: opt.value,
      label: opt.label,
      count,
      ratio: ratioOf(count, total),
    };
  });
}

function localImportRunOut(run: any) {
  return {
    id: String(run?._id || ''),
    account: run?.account || '',
    file: run?.file || '',
    status: run?.status,
    priceTag: run?.priceTag,
    windowMinutes: run?.windowMinutes,
    noteCount: run?.noteCount,
    mediaDone: run?.mediaDone,
    mediaTotal: run?.mediaTotal,
    mediaFailed: run?.mediaFailed,
    regions: run?.regions || [],
    startedAt: run?.startedAt,
    finishedAt: run?.finishedAt,
    durationMs: run?.durationMs,
    error: run?.error,
  };
}

export async function getHuiyanAnalytics() {
  const [
    priceTagAgg,
    provinceAgg,
    provinceByTagAgg,
    cityAgg,
    cityByTagAgg,
    latestAlbumAgg,
    runDocs,
    localRunDocs,
  ] = await Promise.all([
    HuiyanAlbum.aggregate([
      {
        $group: {
          _id: { local: '$isLocal', priceTag: '$priceTag' },
          count: { $sum: 1 },
        },
      },
    ]),
    HuiyanAlbum.aggregate([
      {
        $group: {
          _id: { local: '$isLocal', province: '$province' },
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
            local: '$isLocal',
            priceTag: '$priceTag',
            province: '$province',
          },
          count: { $sum: 1 },
        },
      },
    ]),
    HuiyanAlbum.aggregate([
      {
        $group: {
          _id: { local: '$isLocal', province: '$province', city: '$city' },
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
            local: '$isLocal',
            priceTag: '$priceTag',
            province: '$province',
            city: '$city',
          },
          count: { $sum: 1 },
        },
      },
    ]),
    HuiyanAlbum.aggregate([
      {
        $group: {
          _id: { local: '$isLocal' },
          lastSyncedAt: { $max: '$syncedAt' },
        },
      },
    ]),
    HuiyanSyncRun.find({}).sort({ startedAt: -1 }).limit(20).lean(),
    HuiyanLocalImportRun.find({}).sort({ startedAt: -1 }).limit(20).lean(),
  ]);

  const tagCountBySource: Record<SourceKey, Map<number, number>> = {
    scraper: new Map(),
    local: new Map(),
  };
  const totalBySource: Record<SourceKey, number> = { scraper: 0, local: 0 };
  for (const row of priceTagAgg as any[]) {
    const source = sourceKey(row?._id?.local);
    const count = Number(row?.count) || 0;
    const tag = Number(row?._id?.priceTag);
    totalBySource[source] += count;
    const map = tagCountBySource[source];
    map.set(tag, (map.get(tag) || 0) + count);
  }
  const total = totalBySource.scraper + totalBySource.local;

  const provinceCountsBySource: Record<SourceKey, Map<string, number>> = {
    scraper: new Map(),
    local: new Map(),
  };
  for (const row of provinceAgg as any[]) {
    const source = sourceKey(row?._id?.local);
    const province = normalizeRegionName(row?._id?.province);
    const map = provinceCountsBySource[source];
    map.set(province, (map.get(province) || 0) + (Number(row?.count) || 0));
  }

  const tagProvinceCountsBySource: Record<
    SourceKey,
    Record<number, Map<string, number>>
  > = {
    scraper: { 1: new Map(), 2: new Map() },
    local: { 1: new Map(), 2: new Map() },
  };
  for (const row of provinceByTagAgg as any[]) {
    const tag = Number(row?._id?.priceTag);
    if (tag !== 1 && tag !== 2) continue;
    const source = sourceKey(row?._id?.local);
    const province = String(row?._id?.province || '').trim() || '未知';
    const map = tagProvinceCountsBySource[source][tag];
    map.set(province, (map.get(province) || 0) + (Number(row?.count) || 0));
  }

  const cityRowsBySource: Record<SourceKey, any[]> = { scraper: [], local: [] };
  for (const row of cityAgg as any[]) {
    cityRowsBySource[sourceKey(row?._id?.local)].push(row);
  }
  const tagCityRowsBySource: Record<SourceKey, Record<number, any[]>> = {
    scraper: { 1: [], 2: [] },
    local: { 1: [], 2: [] },
  };
  for (const row of cityByTagAgg as any[]) {
    const tag = Number(row?._id?.priceTag);
    if (tag !== 1 && tag !== 2) continue;
    tagCityRowsBySource[sourceKey(row?._id?.local)][tag].push(row);
  }

  const lastSyncedBySource: Record<SourceKey, Date | null> = {
    scraper: null,
    local: null,
  };
  for (const row of latestAlbumAgg as any[]) {
    const source = sourceKey(row?._id?.local);
    lastSyncedBySource[source] = row?.lastSyncedAt || null;
  }

  const provinces = buildProvinceRows(
    mergeCountMaps(
      provinceCountsBySource.scraper,
      provinceCountsBySource.local,
    ),
    total,
  );
  const combinedTagCounts = mergeCountMaps(
    tagCountBySource.scraper,
    tagCountBySource.local,
  );
  const provincesByTag: Record<string, any[]> = {};
  const citiesByProvinceByTag: Record<
    string,
    Record<string, Array<{ city: string; count: number }>>
  > = {};
  for (const tag of [2, 1]) {
    provincesByTag[String(tag)] = buildProvinceRows(
      mergeCountMaps(
        tagProvinceCountsBySource.scraper[tag],
        tagProvinceCountsBySource.local[tag],
      ),
      combinedTagCounts.get(tag) || 0,
    );
    citiesByProvinceByTag[String(tag)] = buildCitiesMap([
      ...tagCityRowsBySource.scraper[tag],
      ...tagCityRowsBySource.local[tag],
    ]);
  }
  const citiesByProvince = buildCitiesMap(cityAgg as any[]);

  const bySource: Record<SourceKey, any> = {} as Record<SourceKey, any>;
  const overviewSources: Record<SourceKey, any> = {} as Record<SourceKey, any>;
  for (const source of SOURCE_KEYS) {
    const sourceTotal = totalBySource[source];
    const sourceProvinces = buildProvinceRows(
      provinceCountsBySource[source],
      sourceTotal,
    );
    const sourceProvincesByTag: Record<string, any[]> = {};
    const sourceCitiesByProvinceByTag: Record<
      string,
      Record<string, Array<{ city: string; count: number }>>
    > = {};
    for (const tag of [2, 1]) {
      sourceProvincesByTag[String(tag)] = buildProvinceRows(
        tagProvinceCountsBySource[source][tag],
        tagCountBySource[source].get(tag) || 0,
      );
      sourceCitiesByProvinceByTag[String(tag)] = buildCitiesMap(
        tagCityRowsBySource[source][tag],
      );
    }
    bySource[source] = {
      provinces: sourceProvinces,
      provincesByTag: sourceProvincesByTag,
      citiesByProvince: buildCitiesMap(cityRowsBySource[source]),
      citiesByProvinceByTag: sourceCitiesByProvinceByTag,
    };
    overviewSources[source] = {
      total: sourceTotal,
      provinceCount: countCoveredProvinces(sourceProvinces),
      cityCount: countDistinctCities(cityRowsBySource[source]),
      lastSyncedAt: lastSyncedBySource[source],
      priceTags: buildPriceTags(tagCountBySource[source], sourceTotal),
    };
  }

  const recentRuns = (runDocs as any[]).map(withChangeRatios);
  const latestRun =
    recentRuns.find((r) => r.status === 'success' || r.status === 'stopped') ||
    recentRuns[0] ||
    null;
  const recentLocalRuns = (localRunDocs as any[]).map(localImportRunOut);
  const latestLocalRun = recentLocalRuns[0] || null;
  const localLastImportAt =
    latestLocalRun?.finishedAt || latestLocalRun?.startedAt || null;
  if (localLastImportAt) {
    const albumTime = overviewSources.local.lastSyncedAt
      ? new Date(overviewSources.local.lastSyncedAt).getTime()
      : 0;
    const runTime = new Date(localLastImportAt).getTime();
    if (runTime > albumTime) {
      overviewSources.local.lastSyncedAt = new Date(runTime);
    }
  }
  const latestTimes = SOURCE_KEYS.map((s) => overviewSources[s].lastSyncedAt)
    .filter(Boolean)
    .map((d: Date) => new Date(d).getTime());
  const lastSyncedAt = latestTimes.length
    ? new Date(Math.max(...latestTimes))
    : null;

  return {
    overview: {
      total,
      provinceCount: countCoveredProvinces(provinces),
      cityCount: countDistinctCities(cityAgg as any[]),
      lastSyncedAt,
      priceTags: buildPriceTags(combinedTagCounts, total),
      sources: overviewSources,
    },
    latestRun,
    recentRuns,
    latestLocalRun,
    recentLocalRuns,
    provinces,
    provincesByTag,
    citiesByProvince,
    citiesByProvinceByTag,
    bySource,
  };
}
