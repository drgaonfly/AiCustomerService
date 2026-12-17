#!/usr/bin/env node
/**
 * 线上补齐数据脚本：从指定页开始按指定每页条数抓取汇言相册并写入 MongoDB，同时缓存本地媒体。
 * 只做 upsert（新增/更新），不会清理数据库里已有的旧数据。
 *
 * 用法：
 *   node scripts/huiyan-backfill.js
 *   node scripts/huiyan-backfill.js --start=80 --size=25 --tag=all --interval=3000
 *
 * 参数：
 *   --start=80      起始页，默认 80
 *   --size=25       每页条数，默认 25（最大 50）
 *   --tag=all       all/null=全部，1=中圈，2=大圈，默认 all
 *   --interval=3000 每页间隔毫秒，默认 3000
 *   --endPage=115   可选，直接指定结束页；不传时按接口 total / size 计算
 *   --maxPages=500  最大页数保护，默认 500
 */

const path = require('path');
const mongoose = require('mongoose');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const HuiyanAlbumMod = require('../dist/models/huiyanAlbum');
const HuiyanAlbum = HuiyanAlbumMod.default || HuiyanAlbumMod;
const {
  buildHuiyanAlbumDoc,
  matchesPriceTag,
} = require('../dist/services/huiyanAlbumService');
const {
  cacheHuiyanAlbumMedia,
} = require('../dist/services/huiyanMediaService');
const {
  huiyanAlbumsWithServerToken,
  normalizeAlbumQuery,
} = require('../dist/services/huiyanApiService');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      out[arg.slice(2)] = 'true';
    }
  }
  return out;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseTag(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'all' || raw === 'null' || raw === '') return null;
  const n = Number(raw);
  if (n === 1 || n === 2) return n;
  throw new Error('--tag 只支持 1、2、all/null');
}

function tagLabel(tag) {
  if (tag === null) return '全部';
  return tag === 1 ? '中圈' : '大圈';
}

function itemPriceTag(it) {
  const raw = it?.priceTag;
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return 2;
  }
  const n = Number(raw);
  return n === 1 || n === 2 ? n : null;
}

async function fetchPage(tag, size, page) {
  const query = normalizeAlbumQuery({
    creatorId: null,
    province: '',
    city: '',
    area: '',
    keyword: '',
    priceTag: tag,
    workStatus: 1,
    page: { size, current: page },
  });
  const data = await huiyanAlbumsWithServerToken(query, {
    filterDaQuan: false,
  });
  if (String(data?.code) !== '200' && !data?.result) {
    throw new Error(data?.msg || data?.message || '汇言接口返回异常');
  }
  return {
    items: Array.isArray(data?.result?.items) ? data.result.items : [],
    total: Number(data?.result?.total) || 0,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const startPage = clampInt(args.start, 1, 500, 80);
  const size = clampInt(args.size, 1, 50, 25);
  const tag = parseTag(args.tag === undefined ? 'all' : args.tag);
  const intervalMs = clampInt(args.interval, 0, 60_000, 3000);
  const maxPages = clampInt(args.maxPages, 1, 500, 500);

  if (!process.env.MONGODB_URL) {
    throw new Error('缺少 MONGODB_URL，请检查 .env');
  }

  await mongoose.connect(process.env.MONGODB_URL);
  console.log('[backfill] MongoDB 已连接');

  const runId = `backfill-${new Date().toISOString()}`;
  console.log(
    `[backfill] start=${startPage} size=${size} tag=${tagLabel(
      tag,
    )} interval=${intervalMs}ms runId=${runId}`,
  );

  let page = startPage;
  let endPage = args.endPage
    ? clampInt(args.endPage, startPage, maxPages, startPage)
    : 0;
  let rawCount = 0;
  let matchedCount = 0;
  let savedCount = 0;
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let emptyPages = 0;
  let pagesDone = 0;

  while (page <= (endPage || maxPages)) {
    if (page !== startPage) await sleep(intervalMs);

    const { items, total } = await fetchPage(tag, size, page);
    if (page === startPage && !endPage) {
      const calculated =
        total > 0 ? Math.ceil(total / size) : startPage;
      endPage = Math.min(Math.max(calculated, startPage), maxPages);
      console.log(
        `[backfill] 接口首屏 total=${total}，计算结束页=${endPage}（第 ${startPage}-${endPage} 页）`,
      );
    }

    rawCount += items.length;
    pagesDone += 1;
    if (!items.length) emptyPages += 1;

    const matched = items
      .map((it) => ({ it, itemTag: tag ?? itemPriceTag(it) }))
      .filter(
        (x) =>
          x.itemTag !== null && matchesPriceTag(x.it, x.itemTag),
      );
    skipped += items.length - matched.length;
    matchedCount += matched.length;

    const now = new Date();
    const docs = matched
      .map(({ it, itemTag }) =>
        buildHuiyanAlbumDoc(it, runId, now, itemTag),
      )
      .filter(Boolean);

    let pageCreated = 0;
    let pageUpdated = 0;

    if (docs.length) {
      await Promise.all(
        docs.map(async (doc) => {
          doc.localMedia = await cacheHuiyanAlbumMedia(
            doc.raw,
            doc.albumId,
            doc.province,
          );
        }),
      );
      const bulkResult = await HuiyanAlbum.bulkWrite(
        docs.map((doc) => ({
          updateOne: {
            filter: { albumId: doc.albumId },
            update: {
              $set: doc,
              $setOnInsert: { firstSeenAt: now },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      pageCreated = Number(bulkResult?.upsertedCount) || 0;
      const matchedResult = Number(bulkResult?.matchedCount);
      pageUpdated = Number.isFinite(matchedResult)
        ? matchedResult
        : Math.max(0, docs.length - pageCreated);
      created += pageCreated;
      updated += pageUpdated;
      savedCount += docs.length;
    }

    console.log(
      `[backfill] 第 ${page}/${endPage} 页：返回 ${items.length} 条，匹配 ${matched.length} 条，保存 ${docs.length} 条（新增 ${pageCreated}，更新 ${pageUpdated}），累计新增 ${created} 更新 ${updated}`,
    );

    if (page >= endPage) break;
    page += 1;
  }

  console.log(
    `[backfill] 完成：共翻 ${pagesDone} 页，空页 ${emptyPages}，原始 ${rawCount} 条，匹配 ${matchedCount} 条，保存 ${savedCount} 条，其中新增 ${created} 条、更新 ${updated} 条、跳过分类不符 ${skipped} 条`,
  );
}

main()
  .catch((err) => {
    console.error('[backfill] 失败:', err?.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
