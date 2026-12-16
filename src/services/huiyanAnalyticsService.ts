import HuiyanAlbum from '../models/huiyanAlbum';
import HuiyanSyncRun from '../models/huiyanSyncRun';
import { HUIYAN_PRICE_TAG_OPTIONS } from '../models/huiyanSyncSetting';
import { runView } from './huiyanSyncService';

function ratioOf(count: number, total: number) {
  return total > 0 ? count / total : 0;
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
    cityAgg,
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
      {
        $group: {
          _id: { province: '$province', city: '$city' },
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 50 },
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

  const provinces = (provinceAgg as any[]).map((row) => {
    const count = Number(row.count) || 0;
    return {
      province: String(row._id || '').trim() || '未知',
      count,
      ratio: ratioOf(count, total),
    };
  });

  const cities = (cityAgg as any[]).map((row) => {
    const count = Number(row.count) || 0;
    const province = String(row?._id?.province || '').trim() || '未知';
    const city = String(row?._id?.city || '').trim() || '未知';
    return {
      province,
      city,
      label: city === '未知' ? province : `${province} · ${city}`,
      count,
      ratio: ratioOf(count, total),
    };
  });

  const recentRuns = (runDocs as any[]).map(withChangeRatios);
  const latestRun =
    recentRuns.find((r) => r.status === 'success' || r.status === 'stopped') ||
    recentRuns[0] ||
    null;

  return {
    overview: {
      total,
      provinceCount: provinces.filter((p) => p.province !== '未知').length,
      cityCount: (cityDistinct as any[]).filter((v) => String(v || '').trim())
        .length,
      lastSyncedAt: (latestAlbum as any)?.syncedAt || null,
      priceTags,
    },
    latestRun,
    recentRuns,
    provinces,
    cities,
  };
}
