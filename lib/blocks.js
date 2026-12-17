/**
 * Block-level decoding for Flashback replays (protocol 777 / MC 26.3).
 *
 * Block data lives in level_chunk_cache / level_chunk_caches/0 as a stream of
 * [int32 size][ClientboundLevelChunkWithLightPacket packets]. The packet
 * format follows the 26.x protocol definition (protocol 775-777):
 *
 *   packet = varint packetId(46)
 *          + i32 x, i32 z                    (chunk coordinates)
 *          + heightmaps: varint count × {varint type, varint longs, longs}
 *          + chunkData: varint byteLength + bytes   ← sections live here
 *          + blockEntities + light masks ...
 *
 * chunkData is a sequence of ChunkSection records (24 in a 384-block
 * overworld; the section count is NOT a leading varint):
 *
 *   i16 nonEmptyBlockCount, i16 fluidCount
 *   block paletted container (4096 entries)
 *   biome paletted container (64 entries)
 *
 * A paletted container is:
 *
 *   u8 bits
 *   bits === 0              → varint single global state id, no data array
 *   bits <= maxIndirect      → varint paletteCount, paletteCount × varint id
 *       (blocks: maxIndirect 8, biomes: maxIndirect 3)
 *   otherwise               → DIRECT: no palette, entries are global state ids
 *
 *   data: ceil(entries / floor(64 / storageBits)) big-endian longs.
 *         storageBits is 4 for block containers with wire bits 1..4; otherwise
 *         it equals bits. Entries are packed little-end-first inside each long
 *         and never span longs. There is no length prefix (1.21.5+).
 *
 * This layout (protocol 775 / MC 26.1, unchanged in the 26.3 sample) was
 * verified against ghast-protocol 0.4.7 `types/chunk.rs` and against real
 * 26.3 level_chunk_caches/0 data (all 24 sections consume chunkData exactly).
 *
 * State-id tables ship for MC 26.1 (protocol 775, minecraft-data),
 * 26.2 (776) and 26.3 (777, generated from ghast-data 0.6.4's oracle dump of
 * the real 26.3 jar). scanBlocks picks the table from metadata.protocol_version.
 * State ids outside the chosen table still render as "unknown_state_<id>".
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openArchive } from './zip.js';

const SECTION_VOLUME = 4096;
const PACKET_ID_LEVEL_CHUNK_WITH_LIGHT = 46;

const BLOCK_TABLE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'data');
const tableCache = new Map();

/**
 * Pick the mapping table for a replay protocol version. Unknown/newer
 * protocols use 26.3; scanBlocks rejects pre-26.1 protocols explicitly.
 */
function tableSpecFor(protocolVersion) {
  if (protocolVersion === 776) {
    return { file: 'blocks.26.2.json', label: 'ghast-data 0.6.4 / MC 26.2', packetId: 45 };
  }
  if (protocolVersion === 777) {
    return { file: 'blocks.26.3.json', label: 'ghast-data 0.6.4 / MC 26.3', packetId: 46 };
  }
  if (protocolVersion === 775) {
    return {
      file: 'blocks.26.1.json',
      label: 'minecraft-data pc/26.1',
      packetId: 45,
    };
  }
  return { file: 'blocks.26.3.json', label: 'ghast-data 0.6.4 / MC 26.3', packetId: 46 };
}

/**
 * Load the stateId → name table for a protocol version. `blocksPath` overrides
 * the bundled table; otherwise the protocol picks lib/data/blocks.26.x.json.
 *
 * @param {string} [blocksPath] custom JSON table (array of {name,minStateId,maxStateId})
 * @param {number} [protocolVersion] replay metadata.protocol_version
 */
export function loadBlockTable(blocksPath, protocolVersion) {
  const spec = tableSpecFor(protocolVersion);
  const path = blocksPath ?? join(BLOCK_TABLE_DIR, spec.file);
  const cacheKey = `${path}::${blocksPath ? 'custom' : spec.file}::${spec.fallback ?? ''}`;
  const cached = tableCache.get(cacheKey);
  if (cached) return cached;
  if (!existsSync(path)) {
    const missing = { entries: [], maxState: -1, source: `none (table missing: ${spec.file})` };
    tableCache.set(cacheKey, missing);
    return missing;
  }
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  // Build a sorted index by minStateId for binary search; blocks.json entries
  // carry minStateId/maxStateId ranges for stateful blocks.
  const entries = raw
    .map((b) => ({ min: b.minStateId, max: b.maxStateId, name: b.name }))
    .sort((a, b) => a.min - b.min);
  const source = blocksPath
    ? `custom table ${blocksPath}`
    : `${spec.label} (${raw.length} blocks)` + (spec.fallback ? ` — ${spec.fallback}` : '');
  const table = {
    entries,
    maxState: entries[entries.length - 1]?.max ?? -1,
    source,
    protocolVersion: protocolVersion ?? null,
    packetId: spec.packetId,
  };
  tableCache.set(cacheKey, table);
  return table;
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

/**
 * Read one paletted container, returning its decoded values and the cursor
 * after its long array.
 *
 * @param {Buffer} buf chunkData bytes
 * @param {number} pos cursor at the bits byte
 * @param {'blocks'|'biomes'} kind
 */
function readPalettedContainer(buf, pos, kind) {
  const entries = kind === 'blocks' ? SECTION_VOLUME : 64;
  const maxIndirect = kind === 'blocks' ? 8 : 3;
  if (pos >= buf.length) throw new Error('truncated paletted container header');
  const bits = buf[pos];
  pos += 1;
  if (bits > 32) throw new Error(`implausible palette bits ${bits}`);

  let single = null;
  let palette = null;
  if (bits === 0) {
    [single, pos] = rv(buf, pos);
  } else if (bits <= maxIndirect) {
    let paletteLength;
    [paletteLength, pos] = rv(buf, pos);
    if (paletteLength > entries) throw new Error(`palette too large: ${paletteLength}`);
    palette = new Array(paletteLength);
    for (let i = 0; i < paletteLength; i += 1) {
      [palette[i], pos] = rv(buf, pos);
    }
  }

  if (bits === 0) return { bits, single, palette: null, values: null, pos };

  const storageBits = kind === 'blocks' && bits >= 1 && bits <= 4 ? 4 : bits;
  const perLong = Math.floor(64 / storageBits);
  const longCount = Math.ceil(entries / perLong);
  if (pos + longCount * 8 > buf.length) throw new Error('truncated paletted container data');

  const mask = (1n << BigInt(storageBits)) - 1n;
  const values = new Array(entries);
  for (let longIndex = 0; longIndex < longCount; longIndex += 1) {
    let value = 0n;
    const base = pos + longIndex * 8;
    // Longs are big-endian; entries are packed little-end-first inside the long.
    for (let b = 0; b < 8; b += 1) value = (value << 8n) | BigInt(buf[base + b]);
    const count = Math.min(perLong, entries - longIndex * perLong);
    for (let slot = 0; slot < count; slot += 1) {
      values[longIndex * perLong + slot] = Number((value >> BigInt(slot * storageBits)) & mask);
    }
  }
  return { bits, single: null, palette: palette ?? null, direct: palette === null, values, pos: pos + longCount * 8 };
}

/**
 * Decode one level-chunk packet into per-section block composition.
 * Returns { x, z, sections: [{ yBase, blockCount, histogram, undecodable? }] }.
 */
export function decodeChunkPacket(packet, table, options = {}) {
  let p = 0;
  let packetId; [packetId, p] = rv(packet, p);
  const expectedPacketId = options.packetId ?? table.packetId ?? PACKET_ID_LEVEL_CHUNK_WITH_LIGHT;
  if (packetId !== expectedPacketId) {
    throw new Error(`not a level chunk packet (id ${packetId}, expected ${expectedPacketId})`);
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
  if (p + cdLen > packet.length) throw new Error('truncated chunkData');
  const cd = packet.subarray(p, p + cdLen);

  let q = 0;
  const sections = [];
  let undecodable = 0;

  while (q < cd.length) {
    if (q + 4 > cd.length) {
      undecodable += 1;
      break;
    }
    const blockCount = cd.readInt16BE(q);
    const fluidCount = cd.readInt16BE(q + 2);
    q += 4;
    try {
      const blocks = readPalettedContainer(cd, q, 'blocks');
      q = blocks.pos;
      const biomes = readPalettedContainer(cd, q, 'biomes');
      q = biomes.pos;

      const histogram = {};
      if (blocks.bits === 0) {
        const name = stateToName(table, blocks.single);
        histogram[name] = SECTION_VOLUME;
      } else if (blocks.palette) {
        for (const v of blocks.values) {
          const stateId = blocks.palette[v];
          const name = stateId === undefined ? 'invalid_index' : stateToName(table, stateId);
          histogram[name] = (histogram[name] || 0) + 1;
        }
      } else {
        for (const stateId of blocks.values) {
          const name = stateToName(table, stateId);
          histogram[name] = (histogram[name] || 0) + 1;
        }
      }
      sections.push({ blockCount, fluidCount, bits: blocks.bits, histogram });
    } catch (error) {
      sections.push({ blockCount, fluidCount, undecodable: error.message });
      undecodable += 1;
      break;
    }
  }

  // The packet does not carry min_y. Vanilla overworld has 24 sections starting
  // at -64; 16-section dimensions (Nether/End) start at 0. Unknown heights are
  // reported as null rather than guessed.
  const minY = sections.length === 24 ? -64 : sections.length === 16 ? 0 : null;
  for (let s = 0; s < sections.length; s += 1) {
    sections[s].yBase = minY === null ? null : minY + s * 16;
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
  const archive = openArchive(path);
  let protocolVersion = null;
  try {
    if (archive.has('metadata.json')) {
      const protocol = archive.readJson('metadata.json')?.protocol_version;
      if (Number.isInteger(protocol)) protocolVersion = protocol;
    }
  } catch {
    /* metadata is optional for this tool; fall back to the default table */
  }
  if (protocolVersion !== null && protocolVersion < 775) {
    throw new Error(
      `block decoding supports MC 26.1+ (protocol 775-777); protocol ${protocolVersion} is not supported yet`,
    );
  }
  const table = loadBlockTable(options.blocksPath, protocolVersion);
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
    protocolVersion,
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
