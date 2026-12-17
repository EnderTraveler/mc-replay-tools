/**
 * Block-level decoding for Flashback replays (protocol 777 / MC 26.3).
 *
 * Block data lives in level_chunk_caches/0 as a stream of
 * [int32 size][ClientboundLevelChunkWithLightPacket packets]. The packet
 * format was derived from the official protocol definition
 * (PrismarineJS minecraft-data, pc/26.1 — the closest release to 26.3;
 * minor versions do not change wire format):
 *
 *   packet = varint packetId(46)
 *          + i32 x, i32 z                    (chunk coordinates)
 *          + heightmaps: varint count × {varint type, varint longs, longs}
 *          + chunkData: varint byteLength + bytes   ← sections live here
 *          + blockEntities + light masks ...
 *
 * sections = varint count × section, and each section is
 *
 *   varint blockCount
 *   if blockCount === 0 → varint singleStateId (whole section is one block)
 *   else
 *     varint paletteLength
 *     if paletteLength === 0 → DIRECT mode: 15-bit global state ids, no table
 *     else → INDIRECT: paletteLength × varint stateId,
 *            bits = max(4, ceil(log2(paletteLength)))
 *     data: bit-packed array, 4096 entries,
 *           longs are big-endian, NO length prefix (1.21.5+ "noSizePrefix"),
 *           long count = ceil(4096 / floor(64 / bits))
 *
 * KNOWN LIMITATION: the mapping table is minecraft-data pc/26.1 (protocol
 * 775); the sample replays are MC 26.3 (protocol 777). Minor versions do not
 * change wire format, but blocks added in 26.2/26.3 render as
 * "unknown_state_<id>". The table ships as lib/data/blocks.26.1.json and can
 * be replaced with a 26.3 table when minecraft-data publishes one.
 *
 * The stateId → name mapping comes from minecraft-data pc/26.1 blocks.json
 * (minStateId..maxStateId ranges). State ids introduced after 26.1 render as
 * "unknown_state_<id>" — reported honestly, never guessed.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openArchive } from './zip.js';

const SECTION_VOLUME = 4096;
const PACKET_ID_LEVEL_CHUNK_WITH_LIGHT = 46;

let cachedBlocks = null;
let cachedBlocksPath = null;

/**
 * Load the stateId → name table. Prefers a bundled blocks.json next to this
 * module (data/blocks.26.1.json), falls back to ids-only mode.
 */
export function loadBlockTable(blocksPath) {
  if (cachedBlocks && (!blocksPath || blocksPath === cachedBlocksPath)) return cachedBlocks;
  const path = blocksPath ?? join(
    dirname(fileURLToPath(import.meta.url)), 'data', 'blocks.26.1.json',
  );
  if (!existsSync(path)) {
    cachedBlocks = { byMinState: [], maxState: -1, source: 'none' };
    cachedBlocksPath = blocksPath;
    return cachedBlocks;
  }
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  // Build a sorted index by minStateId for binary search; blocks.json entries
  // carry minStateId/maxStateId ranges for stateful blocks.
  const entries = raw
    .map((b) => ({ min: b.minStateId, max: b.maxStateId, name: b.name }))
    .sort((a, b) => a.min - b.min);
  cachedBlocks = {
    entries,
    maxState: entries[entries.length - 1]?.max ?? -1,
    source: `minecraft-data pc/26.1 (${raw.length} blocks)`,
  };
  cachedBlocksPath = blocksPath;
  return cachedBlocks;
}

/** Resolve one stateId to a block name (binary search over ranges). */
export function stateToName(table, stateId) {
  const { entries } = table;
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const e = entries[mid];
    if (stateId < e.min) hi = mid - 1;
    else if (stateId > e.max) lo = mid + 1;
    else return e.name;
  }
  return `unknown_state_${stateId}`;
}

function rv(buf, pos) {
  let value = 0;
  let shift = 0;
  let byte;
  do {
    byte = buf[pos++];
    value |= (byte & 0x7f) << shift;
    shift += 7;
    if (shift > 35) throw new Error('varint too long');
  } while (byte & 0x80);
  return [value >>> 0, pos];
}

function readBitsBigEndian(buf, pos, bits, count) {
  const perLong = Math.floor(64 / bits);
  const mask = BigInt((1 << bits) - 1);
  const values = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const longIdx = Math.floor(i / perLong);
    const shift = BigInt((i % perLong) * bits);
    const base = pos + longIdx * 8;
    let v = 0n;
    for (let b = 7; b >= 0; b -= 1) v = (v << 8n) | BigInt(buf[base + b]);
    values[i] = Number((v >> shift) & mask);
  }
  return values;
}

/**
 * Decode one level-chunk packet into per-section block composition.
 * Returns { x, z, sections: [{ yBase, blockCount, histogram, undecodable? }] }.
 */
export function decodeChunkPacket(packet, table, options = {}) {
  let p = 0;
  let packetId; [packetId, p] = rv(packet, p);
  if (packetId !== PACKET_ID_LEVEL_CHUNK_WITH_LIGHT) {
    throw new Error(`not a level chunk packet (id ${packetId})`);
  }
  const x = packet.readInt32BE(p); p += 4;
  const z = packet.readInt32BE(p); p += 4;

  let hmCount; [hmCount, p] = rv(packet, p);
  for (let i = 0; i < hmCount; i += 1) {
    let longs; [, p] = rv(packet, p); // type (skip)
    [longs, p] = rv(packet, p);
    p += longs * 8;
  }

  let cdLen; [cdLen, p] = rv(packet, p);
  const cd = packet.subarray(p, p + cdLen);

  let q = 0;
  let sectionCount; [sectionCount, q] = rv(cd, q);
  const sections = [];
  let undecodable = 0;

  for (let s = 0; s < sectionCount; s += 1) {
    const yBase = (s - 4) * 16; // 16 sections → Y -64..320, bottom-up
    let blockCount; [blockCount, q] = rv(cd, q);
    if (blockCount === 0) {
      let singleId; [singleId, q] = rv(cd, q);
      sections.push({
        yBase, blockCount: 0, single: stateToName(table, singleId),
        histogram: { [stateToName(table, singleId)]: SECTION_VOLUME },
      });
      continue;
    }
    let paletteLen; [paletteLen, q] = rv(cd, q);
    let ids = null;
    let bits;
    if (paletteLen === 0) {
      // 26.x direct mode: no palette table, fixed 15-bit global state ids.
      bits = 15;
    } else {
      if (paletteLen > 20000) {
        sections.push({ yBase, blockCount, undecodable: 'palette_too_large' });
        undecodable += 1;
        break;
      }
      ids = [];
      for (let i = 0; i < paletteLen; i += 1) {
        let id; [id, q] = rv(cd, q);
        ids.push(id);
      }
      bits = Math.max(4, Math.ceil(Math.log2(paletteLen)));
    }
    const perLong = Math.floor(64 / bits);
    const longCount = Math.ceil(SECTION_VOLUME / perLong);
    if (q + longCount * 8 > cd.length) {
      sections.push({ yBase, blockCount, undecodable: 'truncated_data' });
      undecodable += 1;
      break;
    }
    const values = readBitsBigEndian(cd, q, bits, SECTION_VOLUME);
    q += longCount * 8;
    const histogram = {};
    for (const v of values) {
      const stateId = ids ? (ids[v] ?? -1) : v;
      const name = stateId >= 0 ? stateToName(table, stateId) : 'invalid_index';
      histogram[name] = (histogram[name] || 0) + 1;
    }
    sections.push({ yBase, blockCount, histogram });
  }

  return { x, z, sections, undecodable };
}

/**
 * Scan the level chunk cache of a replay and summarize block composition.
 *
 * @param {string} path replay archive path
 * @param {object} [options]
 * @param {number} [options.maxPackets] how many chunk packets to decode (default 8)
 * @param {string} [options.blocksPath] override path to blocks.json
 */
export function scanBlocks(path, options = {}) {
  const table = loadBlockTable(options.blocksPath);
  const archive = openArchive(path);
  const cacheEntries = archive.names
    .filter((n) => n === 'level_chunk_cache' || n.startsWith('level_chunk_caches/'))
    .sort((a, b) => {
      const na = Number.parseInt(a.slice(a.lastIndexOf('/') + 1), 10);
      const nb = Number.parseInt(b.slice(b.lastIndexOf('/') + 1), 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return a.localeCompare(b);
    });
  if (cacheEntries.length === 0) {
    throw new Error('no level_chunk_cache or level_chunk_caches/ in this replay — block data unavailable');
  }

  const maxPackets = options.maxPackets ?? 8;
  const results = [];
  let skipped = 0;
  let cacheBytes = 0;
  const readCacheEntries = [];

  // Old recordings keep a single `level_chunk_cache`; newer ones shard the
  // same [int32 size][packet] stream into `level_chunk_caches/<n>` entries.
  // Follow numeric shard order and keep reading shards until maxPackets is met.
  for (const cacheEntry of cacheEntries) {
    const buf = archive.read(cacheEntry);
    cacheBytes += buf.length;
    readCacheEntries.push(cacheEntry);
    let offset = 0;
    while (offset + 4 <= buf.length && results.length < maxPackets) {
      const size = buf.readInt32BE(offset);
      if (size <= 0 || offset + 4 + size > buf.length) break;
      const packet = buf.subarray(offset + 4, offset + 4 + size);
      offset += 4 + size;
      try {
        results.push(decodeChunkPacket(packet, table));
      } catch {
        skipped += 1;
      }
    }
    if (results.length >= maxPackets) break;
  }

  return {
    cacheEntry: readCacheEntries[0],
    cacheEntries: readCacheEntries,
    cacheBytes,
    decoded: results.length,
    skipped,
    blockTable: table.source,
    chunks: results.map((r) => ({
      x: r.x,
      z: r.z,
      undecodableSections: r.undecodable,
      topBlocks: (() => {
        const total = {};
        for (const sec of r.sections) {
          for (const [name, count] of Object.entries(sec.histogram || {})) {
            total[name] = (total[name] || 0) + count;
          }
        }
        return Object.entries(total)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([name, count]) => ({ name, count }));
      })(),
    })),
  };
}
