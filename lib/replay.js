/**
 * Replay inspection facade.
 *
 * Detects the replay flavour, then produces one normalized summary the agent
 * tools and the Web panel can both render.
 *
 * Supported today:
 *   - Flashback (metadata.json + c<N>.flashback chunks)  -- full action-level parse
 *   - ReplayMod  (metaData.json + recording.tmc)          -- container + packet framing
 */

import { basename } from 'node:path';
import { openArchive } from './zip.js';
import {
  scanChunkActions,
  groupIntoTicks,
  shortActionName,
  readChunkHeader,
  FLASHBACK_MAGIC,
} from './flashback.js';

export const REPLAY_KIND = {
  FLASHBACK: 'flashback',
  REPLAYMOD: 'replaymod',
  UNKNOWN: 'unknown',
};

/** Detect the replay flavour from the archive's entry names. */
export function detectKind(archive) {
  const names = archive.names;
  if (names.includes('metadata.json') && names.some((n) => n.endsWith('.flashback'))) {
    return REPLAY_KIND.FLASHBACK;
  }
  if (names.includes('metaData.json') || names.some((n) => n.startsWith('recording.tmc'))) {
    return REPLAY_KIND.REPLAYMOD;
  }
  return REPLAY_KIND.UNKNOWN;
}

/** Chunk entries of a Flashback archive, in recording order. */
function flashbackChunkNames(archive, metadata) {
  const declared = metadata && metadata.chunks ? Object.keys(metadata.chunks) : [];
  const present = archive.names.filter((name) => name.endsWith('.flashback'));
  const ordered = declared.filter((name) => present.includes(name));
  const extra = present.filter((name) => !ordered.includes(name));
  return [...ordered, ...extra].sort((a, b) => {
    const na = Number.parseInt(a.match(/(\d+)/)?.[1] ?? '0', 10);
    const nb = Number.parseInt(b.match(/(\d+)/)?.[1] ?? '0', 10);
    return na - nb;
  });
}

/** Summarize a Flashback replay. */
export function analyzeFlashback(archive, options = {}) {
  const { scanChunks = true, maxActionsPerChunk = Infinity } = options;
  const metadata = archive.has('metadata.json') ? archive.readJson('metadata.json') : null;
  const chunkNames = flashbackChunkNames(archive, metadata);

  const chunks = chunkNames.map((name) => {
    const entry = archive.entry(name);
    const declared = metadata?.chunks?.[name] ?? null;
    const base = {
      name,
      compressedSize: entry.compressedSize,
      size: entry.size,
      declaredDuration: declared?.duration ?? null,
      forcePlaySnapshot: declared?.forcePlaySnapshot ?? null,
    };
    if (!scanChunks) return base;

    try {
      const bytes = archive.read(name);
      const scan = scanChunkActions(bytes, { maxActions: maxActionsPerChunk });
      return {
        ...base,
        ok: true,
        magic: `0x${scan.header.magic.toString(16)}`,
        actions: scan.header.actions.map(shortActionName),
        snapshotSize: scan.header.snapshotSize,
        snapshotActions: scan.snapshotActions,
        actionCount: scan.actionCount,
        ticks: scan.ticks,
        histogram: scan.histogram,
      };
    } catch (error) {
      return { ...base, ok: false, error: error.message };
    }
  });

  const totalTicks =
    metadata?.total_ticks ??
    chunks.reduce((sum, chunk) => sum + (chunk.ticks ?? chunk.declaredDuration ?? 0), 0);

  return {
    kind: REPLAY_KIND.FLASHBACK,
    path: archive.path,
    fileName: basename(archive.path),
    metadata: {
      uuid: metadata?.uuid ?? null,
      name: metadata?.name ?? null,
      versionString: metadata?.version_string ?? null,
      worldName: metadata?.world_name ?? null,
      dataVersion: metadata?.data_version ?? null,
      protocolVersion: metadata?.protocol_version ?? null,
      totalTicks,
      durationSeconds: totalTicks / 20,
      markers: metadata?.markers ?? {},
      modCount: metadata?.modVersions ? Object.keys(metadata.modVersions).length : 0,
      mods: metadata?.modVersions ?? {},
    },
    entries: archive.names.map((name) => {
      const entry = archive.entry(name);
      return { name, size: entry.size, compressedSize: entry.compressedSize };
    }),
    chunks,
    hasIcon: archive.has('icon.png'),
    hasBlockCache:
      archive.has('level_chunk_cache') || archive.names.some((n) => n.startsWith('level_chunk_caches/')),
  };
}

/**
 * Summarize a ReplayMod replay.
 *
 * recording.tmc is a self-describing packet stream: each packet is
 * int32 timestamp, int32 length, then the payload. The payload's own framing
 * (varint packet id + data) needs a protocol table, so this reports sizes and
 * timestamps only and leaves field decoding to a later step.
 */
export function analyzeReplayMod(archive, options = {}) {
  // A full scan of a real 95-minute, 32 MB .mcpr is ~980k packets and takes
  // about a second; the old 200k cap silently stopped the "last timestamp"
  // early. Scan all packets by default; callers can still pass a cap.
  const { scanPackets = true, maxPackets = Infinity } = options;
  const metadata = archive.has('metaData.json') ? archive.readJson('metaData.json') : null;
  const markers = archive.has('markers.json') ? archive.readJson('markers.json') : null;
  const mods = archive.has('mods.json') ? archive.readJson('mods.json') : null;

  // The packet stream is recording.tmcpr in current ReplayMod builds and
  // recording.tmc in older ones; take whichever the archive actually carries.
  const recordingName = archive.names.find(
    (name) => name === 'recording.tmcpr' || name === 'recording.tmc',
  );
  let packets = null;
  if (scanPackets && recordingName) {
    packets = scanTmc(archive.read(recordingName), maxPackets);
  }

  const durationMs = metadata?.duration ?? (packets?.lastTimestamp ?? 0);

  return {
    kind: REPLAY_KIND.REPLAYMOD,
    path: archive.path,
    fileName: basename(archive.path),
    metadata: {
      singleplayer: metadata?.singleplayer ?? null,
      serverName: metadata?.serverName ?? null,
      durationMs,
      durationSeconds: durationMs / 1000,
      date: metadata?.date ?? null,
      mcversion: metadata?.mcversion ?? null,
      fileFormat: metadata?.fileFormat ?? null,
      fileFormatVersion: metadata?.fileFormatVersion ?? null,
      protocol: metadata?.protocol ?? null,
      generator: metadata?.generator ?? null,
      selfId: metadata?.selfId ?? null,
      players: metadata?.players ?? [],
      markers: markers ?? [],
      modCount: Array.isArray(mods) ? mods.length : 0,
    },
    entries: archive.names.map((name) => {
      const entry = archive.entry(name);
      return { name, size: entry.size, compressedSize: entry.compressedSize };
    }),
    packets,
    hasIcon: archive.names.some((n) => /^icon\.(png|jpe?g)$/i.test(n)),
  };
}

/** Walk the packet framing of a recording.tmc buffer. */
function scanTmc(buffer, maxPackets) {
  let offset = 0;
  let count = 0;
  let firstTimestamp = null;
  let lastTimestamp = 0;
  let totalPayload = 0;
  const sizeBuckets = [];

  while (offset + 8 <= buffer.length && count < maxPackets) {
    const timestamp = buffer.readInt32BE(offset);
    const length = buffer.readInt32BE(offset + 4);
    if (length < 0 || offset + 8 + length > buffer.length) break;
    if (firstTimestamp === null) firstTimestamp = timestamp;
    lastTimestamp = timestamp;
    totalPayload += length;
    if (sizeBuckets.length < 512) sizeBuckets.push(length);
    offset += 8 + length;
    count += 1;
  }

  return {
    packetCount: count,
    firstTimestamp: firstTimestamp ?? 0,
    lastTimestamp,
    totalPayload,
    truncated: offset < buffer.length,
    averagePayload: count > 0 ? Math.round(totalPayload / count) : 0,
    sizeSamples: sizeBuckets,
  };
}

/** Analyze any supported replay file. */
export function analyzeReplay(path, options = {}) {
  const archive = openArchive(path);
  const kind = detectKind(archive);
  if (kind === REPLAY_KIND.FLASHBACK) return analyzeFlashback(archive, options);
  if (kind === REPLAY_KIND.REPLAYMOD) return analyzeReplayMod(archive, options);
  return {
    kind: REPLAY_KIND.UNKNOWN,
    path,
    fileName: basename(path),
    entries: archive.names.map((name) => {
      const entry = archive.entry(name);
      return { name, size: entry.size, compressedSize: entry.compressedSize };
    }),
    error:
      'unrecognized replay archive: expected Flashback (metadata.json + *.flashback) or ReplayMod (metaData.json / recording.tmc)',
  };
}

/** Detailed dump of one Flashback chunk, including per-tick action grouping. */
export function inspectChunk(path, chunkName, options = {}) {
  const { maxActions = 500, maxTicks = 50 } = options;
  const archive = openArchive(path);
  if (!archive.has(chunkName)) {
    throw new Error(`chunk not found: ${chunkName}`);
  }
  const bytes = archive.read(chunkName);
  const scan = scanChunkActions(bytes, { includeOffsets: true, maxActions });
  const ticks = groupIntoTicks(scan.actions.slice(0, maxActions));

  return {
    chunk: chunkName,
    magic: `0x${scan.header.magic.toString(16)}`,
    actions: scan.header.actions.map(shortActionName),
    snapshotSize: scan.header.snapshotSize,
    snapshotActions: scan.snapshotActions,
    actionStart: scan.header.actionStart,
    totalSize: scan.header.totalSize,
    actionCount: scan.actionCount,
    ticks: scan.ticks,
    histogram: scan.histogram,
    sampleActions: scan.actions,
    sampleTicks: ticks.slice(0, maxTicks).map((actions, index) => ({
      tick: index,
      actions: actions.map((action) => ({ name: action.short, length: action.length })),
    })),
  };
}

export { openArchive, FLASHBACK_MAGIC, readChunkHeader, scanChunkActions };
