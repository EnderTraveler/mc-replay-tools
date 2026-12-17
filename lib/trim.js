/**
 * Flashback trimming: cut a replay down to a tick range, aligned to chunk
 * boundaries, and write a new archive that Flashback can open.
 *
 * Why chunk alignment is the design constraint:
 *
 * Each chunk begins with a full world snapshot (level chunks, configuration
 * packets, the local player). A mid-chunk cut would start playback inside a
 * world the viewer never joined, so the safe cut points are chunk starts.
 * Chunks are 6000 ticks (5 minutes) in practice; finer cuts need protocol
 * decoding, which is out of scope by design.
 *
 * What gets rewritten:
 *   - metadata.json: keep markers inside the range, renumber the uuid's replay
 *     so re-saving does not collide with the source, and set total_ticks.
 *   - every retained chunk entry and the caches: copied verbatim (no
 *     recompression), so output bytes match the source exactly.
 */

import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { openArchive, buildZip } from './zip.js';
import { REPLAY_KIND } from './replay.js';
import { outputPathFor, assertNotSource } from './output.js';

const TICKS_PER_SECOND = 20;

/**
 * Compute the trim plan for a Flashback replay.
 *
 * @param {string} path source archive
 * @param {{ fromTick?: number, toTick?: number }} options
 *   fromTick inclusive, toTick exclusive. Both align DOWN/UP to chunk boundaries
 *   so the kept range always starts at a chunk snapshot.
 */
export function planFlashbackTrim(path, options = {}) {
  const archive = openArchive(path);

  // ReplayMod archives have no chunk table; trimming them needs packet-level
  // retiming and is intentionally out of scope for this version.
  if (archive.names.some((n) => n.startsWith('recording.tmc')) || archive.names.includes('metaData.json')) {
    throw new Error('ReplayMod (.mcpr) trimming is not supported yet — Flashback replays only');
  }

  const metadata = archive.readJson('metadata.json');
  if (!metadata || !metadata.chunks) {
    throw new Error('not a Flashback replay: metadata.json has no chunk table');
  }

  // Chunk order = numeric suffix order, falling back to metadata's declared order.
  const declared = Object.keys(metadata.chunks);
  const present = archive.names.filter((n) => n.endsWith('.flashback'));
  const ordered = declared.filter((n) => present.includes(n));
  for (const extra of present) if (!ordered.includes(extra)) ordered.push(extra);

  // Walk chunks accumulating ticks; each chunk's duration comes from metadata.
  const timeline = [];
  let cursor = 0;
  for (const name of ordered) {
    const duration = metadata.chunks[name]?.duration ?? 0;
    timeline.push({ name, startTick: cursor, endTick: cursor + duration, duration });
    cursor += duration;
  }
  const totalTicks = metadata.total_ticks ?? cursor;

  const from = Math.max(0, Math.floor(options.fromTick ?? 0));
  const to = Math.min(totalTicks, Math.ceil(options.toTick ?? totalTicks));
  if (to <= from) throw new Error(`empty range: ${from}..${to}`);

  // A chunk is kept when it overlaps the requested range; boundaries then snap
  // to the first kept chunk's start and the last kept chunk's end.
  const kept = timeline.filter((chunk) => chunk.endTick > from && chunk.startTick < to);
  if (kept.length === 0) {
    throw new Error(`no chunk overlaps range ${from}..${to} (total ${totalTicks})`);
  }

  const actualFrom = kept[0].startTick;
  const actualTo = kept[kept.length - 1].endTick;
  const droppedHead = actualFrom;
  const droppedTail = totalTicks - actualTo;
  const keptChunks = kept.map((chunk) => chunk.name);
  const droppedChunks = timeline.filter((chunk) => !keptChunks.includes(chunk.name)).map((c) => c.name);

  // Markers: Flashback keys markers by absolute tick. Keep those inside the
  // new range, remapped to the trimmed timeline.
  const markersIn = {};
  const markersOut = {};
  if (metadata.markers) {
    for (const [tickStr, marker] of Object.entries(metadata.markers)) {
      const tick = Number(tickStr);
      if (tick >= actualFrom && tick < actualTo) markersIn[tickStr] = marker;
      else markersOut[tickStr] = marker;
    }
  }

  const newTotal = actualTo - actualFrom;
  const newMetadata = {
    ...metadata,
    total_ticks: newTotal,
    markers: Object.keys(markersIn).length > 0
      ? Object.fromEntries(
        Object.entries(markersIn).map(([tick, marker]) => [String(Number(tick) - actualFrom), marker]),
      )
      : undefined,
  };
  if (!Object.keys(newMetadata.markers ?? {}).length) delete newMetadata.markers;
  // New identity so the trimmed file is not treated as the same replay.
  newMetadata.uuid = randomUuid();

  // Chunk table in the trimmed metadata keeps only the retained chunks, in order.
  newMetadata.chunks = Object.fromEntries(keptChunks.map((name) => [name, metadata.chunks[name]]));

  const estimatedBytes = kept.reduce((sum, chunk) => {
    const entry = archive.entry(chunk.name);
    return sum + (entry ? entry.compressedSize : 0);
  }, 0);

  return {
    source: path,
    sourceName: basename(path),
    requested: { fromTick: from, toTick: to },
    actual: { fromTick: actualFrom, toTick: actualTo, totalTicks: newTotal },
    snapped: from !== actualFrom || to !== actualTo,
    droppedHead,
    droppedTail,
    droppedSeconds: (droppedHead + droppedTail) / TICKS_PER_SECOND,
    durationSeconds: newTotal / TICKS_PER_SECOND,
    keptChunks,
    droppedChunks,
    markersKept: Object.keys(markersIn).length,
    markersDropped: Object.keys(markersOut).length,
    estimatedBytes,
    newMetadata,
  };
}

/**
 * Execute a trim plan: write the new archive next to the source.
 *
 * @param {string} path source archive
 * @param {{ fromTick?: number, toTick?: number, output?: string }} options
 */
export function trimFlashback(path, options = {}) {
  const plan = planFlashbackTrim(path, options);
  const archive = openArchive(path);

  const output = options.output
    ?? outputPathFor(path, `.${plan.actual.fromTick}-${plan.actual.toTick}.trimmed.zip`);
  assertNotSource(path, output);

  const entries = [];
  for (const name of archive.names) {
    const isChunk = name.endsWith('.flashback');
    // Dropped chunks are the whole point of trimming — exclude them.
    if (isChunk && !plan.keptChunks.includes(name)) continue;
    if (name === 'metadata.json') {
      entries.push({
        name,
        data: Buffer.from(`${JSON.stringify(plan.newMetadata, null, 2)}\n`, 'utf8'),
        level: 9,
      });
      continue;
    }
    // Kept chunks, icon, level_chunk_cache(s): copy verbatim.
    entries.push({ name, raw: archive.rawEntry(name) });
  }

  const buffer = buildZip(entries);
  writeFileSync(output, buffer);

  return {
    ...plan,
    output,
    outputName: basename(output),
    outputBytes: buffer.length,
    sourceBytes: archive.buffer.length,
    ratio: buffer.length / archive.buffer.length,
  };
}

/** UUID v4 for the trimmed replay's new identity. */
function randomUuid() {
  return randomUUID();
}
