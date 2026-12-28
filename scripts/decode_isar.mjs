import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const TARGET_ARG = process.argv[2];
const ISAR_FILE =
  TARGET_ARG ||
  fs.readdirSync(".").find((f) => f.toLowerCase().endsWith(".isar"));

if (!ISAR_FILE || !fs.existsSync(ISAR_FILE)) {
  console.error("Error: 当前目录下没有找到 .isar 文件，也可传入路径：node decode_isar.mjs xxx.isar");
  process.exit(1);
}

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "isar-decode-"));
const COPY_PATH = path.join(TMP_DIR, path.basename(ISAR_FILE));
fs.copyFileSync(ISAR_FILE, COPY_PATH);

const data = fs.readFileSync(COPY_PATH);
const PS = 4096;
const TOTAL_PAGES = Math.floor(data.length / PS);
const MDBX_I64_NULL = -(1n << 63n);
const SIGN_BIT = 1n << 63n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

function readPage(pgno) {
  return data.subarray(pgno * PS, (pgno + 1) * PS);
}

function parseNode(pg, pos) {
  const dsize = pg.readUInt32LE(pos);
  const nflags = pg.readUInt8(pos + 4);
  const ksize = pg.readUInt16LE(pos + 6);
  const key = pg.subarray(pos + 8, pos + 8 + ksize);
  const valOff = pos + 8 + ksize;
  if (nflags & 0x01) {
    // N_BIGDATA overflow page
    const bigPgno = pg.readUInt32LE(valOff);
    const start = bigPgno * PS + 20;
    const val = data.subarray(start, Math.min(data.length, start + dsize));
    return { key, val, nflags };
  }
  return { key, val: pg.subarray(valOff, valOff + dsize), nflags };
}

function readLeafPage(pgno) {
  const pg = readPage(pgno);
  const lower = pg.readUInt16LE(12);
  const nkeys = Math.floor(lower / 2);
  const items = [];
  for (let i = 0; i < nkeys; i++) {
    const off = pg.readUInt16LE(20 + i * 2);
    items.push(parseNode(pg, off + 20));
  }
  return items;
}

function dumpTree(rootPgno, visited = new Set()) {
  if (!rootPgno || rootPgno === 0xffffffff || rootPgno >= TOTAL_PAGES) return [];
  if (visited.has(rootPgno)) return [];
  visited.add(rootPgno);

  const pg = readPage(rootPgno);
  const flags = pg.readUInt16LE(10);
  const lower = pg.readUInt16LE(12);
  const nkeys = Math.floor(lower / 2);

  if (flags & 0x02) {
    return readLeafPage(rootPgno);
  }
  if (flags & 0x01) {
    const out = [];
    for (let i = 0; i < nkeys; i++) {
      const off = pg.readUInt16LE(20 + i * 2);
      const childPgno = pg.readUInt32LE(off + 20);
      out.push(...dumpTree(childPgno, visited));
    }
    return out;
  }
  return [];
}

// Discover named MDBX sub-databases by picking the newest version of each tree entry
function findNamedDatabases() {
  const candidates = [];
  for (let p = 0; p < TOTAL_PAGES; p++) {
    const pg = readPage(p);
    const txnid = pg.readBigUInt64LE(0);
    const flags = pg.readUInt16LE(10);
    const lower = pg.readUInt16LE(12);
    const upper = pg.readUInt16LE(14);
    if ((flags & 0x0f) !== 0x02) continue;
    if (lower < 2 || lower > upper || upper > PS) continue;

    const nkeys = Math.floor(lower / 2);
    let treeCount = 0;
    const entries = [];
    let valid = true;

    for (let i = 0; i < nkeys; i++) {
      const off = pg.readUInt16LE(20 + i * 2);
      const pos = off + 20;
      if (pos + 8 > PS) { valid = false; break; }
      const dsize = pg.readUInt32LE(pos);
      const nflags = pg.readUInt8(pos + 4);
      const ksize = pg.readUInt16LE(pos + 6);
      if (pos + 8 + ksize + (nflags & 0x01 ? 4 : dsize) > PS) { valid = false; break; }
      if ((nflags & 0x02) && dsize === 48 && ksize > 0 && ksize < 128) {
        const name = pg.subarray(pos + 8, pos + 8 + ksize).toString("utf8");
        if (/^[\x20-\x7e]+$/.test(name)) {
          const valOff = pos + 8 + ksize;
          const rootPgno = pg.readUInt32LE(valOff + 8);
          entries.push({ name, rootPgno, txnid });
          treeCount++;
        }
      }
    }
    if (valid && treeCount > 0 && treeCount === nkeys) {
      candidates.push({ pgno: p, txnid, entries });
    }
  }

  // Keep the latest txnid entry for each database name
  const dbMap = new Map();
  for (const c of candidates) {
    for (const e of c.entries) {
      const prev = dbMap.get(e.name);
      if (!prev || e.txnid >= prev.txnid) {
        dbMap.set(e.name, { rootPgno: e.rootPgno, txnid: e.txnid });
      }
    }
  }
  return dbMap;
}

function u24(buf, off) {
  if (off < 0 || off + 3 > buf.length) return 0;
  return buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
}

function propSize(t) {
  if (t === "Bool" || t === "Byte") return 1;
  if (t === "Int" || t === "Float") return 4;
  if (t === "Long" || t === "Double") return 8;
  return 3;
}

function toJsonLong(big) {
  if (big === MDBX_I64_NULL) return null;
  if (big >= MIN_SAFE && big <= MAX_SAFE) return Number(big);
  return big.toString();
}

function decodeKeyId(key) {
  if (key.length === 8) {
    const id = key.readBigUInt64LE(0) ^ SIGN_BIT;
    const signed = BigInt.asIntN(64, id);
    return toJsonLong(signed);
  }
  return key.toString("hex");
}

function schemaStaticSize(schemas, name) {
  const s = schemas.get(name);
  if (!s) return 0;
  let sum = 2;
  for (const p of s.properties) sum += propSize(p.type);
  return sum;
}

function decodeObject(buf, schemaName, schemas) {
  const schema = schemas.get(schemaName);
  if (!schema || !buf || buf.length < 2) return null;

  const ss = buf.readUInt16LE(0);
  let pos = 2;
  const obj = {};

  for (const p of schema.properties) {
    const { name, type, target } = p;
    const sz = propSize(type);
    if (pos + sz > 2 + ss || pos + sz > buf.length) {
      obj[name] = null;
      pos += sz;
      continue;
    }

    if (type === "Bool") {
      const b = buf[pos];
      obj[name] = b === 0 ? null : b === 2;
    } else if (type === "Byte") {
      obj[name] = buf[pos];
    } else if (type === "Int") {
      const v = buf.readInt32LE(pos);
      obj[name] = v === -2147483648 ? null : v;
    } else if (type === "Float") {
      obj[name] = buf.readFloatLE(pos);
    } else if (type === "Long") {
      obj[name] = toJsonLong(buf.readBigInt64LE(pos));
    } else if (type === "Double") {
      obj[name] = buf.readDoubleLE(pos);
    } else if (type === "String") {
      const off = u24(buf, pos);
      if (off === 0 || off + 3 > buf.length) {
        obj[name] = null;
      } else {
        const slen = u24(buf, off);
        const end = Math.min(buf.length, off + 3 + slen);
        obj[name] = buf.subarray(off + 3, end).toString("utf8");
      }
    } else if (type === "StringList") {
      const off = u24(buf, pos);
      if (off === 0 || off + 3 > buf.length) {
        obj[name] = null;
      } else {
        const cnt = u24(buf, off);
        const lst = [];
        let lp = off + 3;
        for (let i = 0; i < cnt && lp + 3 <= buf.length; i++) {
          const soff = u24(buf, lp);
          lp += 3;
          if (soff === 0 || soff + 3 > buf.length) {
            lst.push(null);
          } else {
            const slen = u24(buf, soff);
            const end = Math.min(buf.length, soff + 3 + slen);
            lst.push(buf.subarray(soff + 3, end).toString("utf8"));
          }
        }
        obj[name] = lst;
      }
    } else if (type === "LongList") {
      const off = u24(buf, pos);
      if (off === 0 || off + 3 > buf.length) {
        obj[name] = null;
      } else {
        const cnt = u24(buf, off);
        const lst = [];
        for (let i = 0; i < cnt && off + 3 + (i + 1) * 8 <= buf.length; i++) {
          lst.push(toJsonLong(buf.readBigInt64LE(off + 3 + i * 8)));
        }
        obj[name] = lst;
      }
    } else if (type === "Object") {
      const off = u24(buf, pos);
      if (off === 0 || off + 3 > buf.length) {
        obj[name] = null;
      } else {
        const olen = u24(buf, off);
        const end = Math.min(buf.length, off + 3 + olen);
        obj[name] = decodeObject(buf.subarray(off + 3, end), target, schemas);
      }
    } else if (type === "ObjectList") {
      const off = u24(buf, pos);
      if (off === 0 || off + 3 > buf.length) {
        obj[name] = null;
      } else {
        const cnt = u24(buf, off);
        const expectedSS = schemaStaticSize(schemas, target);
        const lst = [];
        let lp = off + 3;
        let cursor = off + 3 + cnt * 3;
        for (let i = 0; i < cnt && lp + 3 <= buf.length; i++) {
          const olen = u24(buf, lp);
          lp += 3;
          if (olen === 0) {
            lst.push(null);
            continue;
          }
          if (expectedSS > 0) {
            while (cursor + 2 < buf.length && buf.readUInt16LE(cursor) !== expectedSS) {
              cursor++;
            }
          }
          if (cursor + 2 <= buf.length) {
            lst.push(decodeObject(buf.subarray(cursor), target, schemas));
          }
          cursor += Math.max(1, olen - 1);
        }
        obj[name] = lst;
      }
    } else {
      obj[name] = `<unhandled:${type}>`;
    }
    pos += sz;
  }
  return obj;
}

try {
  console.log(`Reading ${ISAR_FILE} (${data.length} bytes, ${TOTAL_PAGES} pages)...`);
  const dbMap = findNamedDatabases();
  const infoEntry = dbMap.get("_info");
  if (!infoEntry) {
    throw new Error("未能定位到 _info 表，请确认这是有效的 Isar v3 数据库文件。");
  }

  const schemas = new Map();
  for (const { key, val } of dumpTree(infoEntry.rootPgno)) {
    const name = key.toString("utf8");
    schemas.set(name, JSON.parse(val.toString("utf8")));
  }
  console.log(`Loaded ${schemas.size} schemas.`);

  const result = {};
  for (const [name, schema] of schemas.entries()) {
    if (schema.embedded) continue;
    const entry = dbMap.get(name);
    if (!entry || entry.rootPgno === 0xffffffff) {
      result[name] = [];
      continue;
    }
    const rows = [];
    for (const { key, val } of dumpTree(entry.rootPgno)) {
      const rec = decodeObject(val, name, schemas);
      if (rec) {
        rec._isarId = decodeKeyId(key);
        rows.push(rec);
      }
    }
    result[name] = rows;
    if (rows.length > 0) {
      console.log(`  ${name}: ${rows.length} rows`);
    }
  }

  const baseName = path.basename(ISAR_FILE, path.extname(ISAR_FILE));
  const outPath = path.resolve(`./${baseName}_decoded.json`);
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2), "utf8");
  console.log(`\nDone. Saved to ${outPath}`);
} finally {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
}