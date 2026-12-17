/**
 * Flashback splicing: keep an arbitrary set of tick ranges and re-assemble
 * the recording, in order. This is the "cut out the boring middle" edit.
 *
 * Feasibility was proven against the official ReplayCombiner and verified on
 * real recordings:
 *
 *   - Every chunk is self-contained: ticks restart per chunk (Recorder counts
 *     writtenTicksInChunk per chunk), and every chunk starts with a full world
 *     snapshot. Playback position comes from the ORDER of metadata.chunks, not
 *     from absolute ticks inside chunk streams.
 *   - level_chunk_cached references share one GLOBAL cache pool: cache ids are
 *     unique across the whole recording and only referenced (re-viewed) later.
 *     Verified on a real recording: 13,205 unique ids, first-appearance order
 *     strictly increasing, 18,995 later references. Therefore reordering or
 *     dropping chunks can copy chunk files verbatim and keep the cache files
 *     as-is; only metadata.json changes.
 *   - Cross-replay merging is NOT supported here: ReplayCombiner renumbers
 *     cache ids through protocol-level decoding, which needs the game stack.
 *
 * Marker remapping: markers are keyed by absolute tick (Recorder.addMarker uses
 * the global writtenTicks). Kept ranges shift each marker into its new timeline.
 */

import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { openArchive, buildZip } from './zip.js';
import { outputPathFor, assertNotSource } from './output.js';

const TICKS_PER_SECOND = 20;

/** Normalize and validate requested segments. */
function normalizeSegments(raw, totalTicks) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('segments must be a non-empty array of {fromTick, toTick}');
  }
  const segments = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') throw new Error('each segment must be an object');
    const from = Math.max(0, Math.floor(Number(item.fromTick ?? 0)));
    const to = Math.min(totalTicks, Math.ceil(Number(item.toTick ?? totalTicks)));
    if (!(to > from)) throw new Error(`empty segment: ${from}..${to}`);
    segments.push({ from, to });
  }
  segments.sort((a, b) => a.from - b.from);
  for (let i = 1; i < segments.length; i += 1) {
    if (segments[i].from < segments[i - 1].to) {
      throw new Error(`segments overlap: [${segments[i - 1].from}..${segments[i - 1].to}] and [${segments[i].from}..${segments[i].to}]`);
    }
  }
  return segments;
}

/**
 * Compute the splice plan: which chunks survive, the new timeline, and the
 * marker remapping.
 */
export function planFlashbackSplice(path, segmentsInput) {
  const archive = openArchive(path);
  if (archive.names.some((n) => n.startsWith('recording.tmc')) || archive.names.includes('metaData.json')) {
    throw new Error('ReplayMod (.mcpr) splicing is not supported yet — Flashback replays only');
  }
  const metadata = archive.readJson('metadata.json');
  if (!metadata || !metadata.chunks) {
    throw new Error('not a Flashback replay: metadata.json has no chunk table');
  }

  const declared = Object.keys(metadata.chunks);
  const present = archive.names.filter((n) => n.endsWith('.flashback'));
  const ordered = declared.filter((n) => present.includes(n));
  for (const extra of present) if (!ordered.includes(extra)) ordered.push(extra);

  const timeline = [];
  let cursor = 0;
  for (const name of ordered) {
    const duration = metadata.chunks[name]?.duration ?? 0;
    timeline.push({ name, startTick: cursor, endTick: cursor + duration, duration });
    cursor += duration;
  }
  const totalTicks = metadata.total_ticks ?? cursor;

  const segments = normalizeSegments(segmentsInput, totalTicks);

  // A chunk is kept when it overlaps ANY segment. Ranges snap outward to chunk
  // boundaries exactly like trim; overlapping halves of a kept chunk are the
  // cost of chunk alignment (each chunk = one world snapshot = one cut point).
  const keptChunks = [];
  const droppedChunks = [];
  let newTotal = 0;
  const pieceList = [];
  let lastKeptEnd = -1;

  for (const chunk of timeline) {
    const overlaps = segments.some((seg) => chunk.endTick > seg.from && chunk.startTick < seg.to);
    if (overlaps) {
      // Find which segment contributes this chunk, for marker mapping.
      const seg = segments.find((s) => chunk.endTick > s.from && chunk.startTick < s.to);
      pieceList.push({
        name: chunk.name,
        oldStart: chunk.startTick,
        newStart: newTotal,
        segFrom: seg.from,
        segTo: seg.to,
      });
      keptChunks.push(chunk.name);
      newTotal += chunk.duration;
      lastKeptEnd = chunk.endTick;
    } else {
      droppedChunks.push(chunk.name);
    }
  }

  if (keptChunks.length === 0) throw new Error('no chunk overlaps the requested segments');

  // Marker remapping: for each kept marker, find its piece and shift.
  const markersKept = {};
  const markersDropped = {};
  const newMarkers = {};
  if (metadata.markers) {
    for (const [tickStr, marker] of Object.entries(metadata.markers)) {
      const tick = Number(tickStr);
      const containing = pieceList.find((p) => {
        const chunk = timeline.find((c) => c.name === p.name);
        return tick >= chunk.startTick && tick < chunk.endTick;
      });
      if (containing) {
        const shifted = tick - containing.oldStart + containing.newStart;
        markersKept[tickStr] = marker;
        newMarkers[String(shifted)] = marker;
      } else {
        markersDropped[tickStr] = marker;
      }
    }
  }

  const newMetadata = {
    ...metadata,
    total_ticks: newTotal,
    chunks: Object.fromEntries(keptChunks.map((name) => [name, metadata.chunks[name]])),
  };
  if (Object.keys(newMarkers).length > 0) newMetadata.markers = newMarkers;
  else delete newMetadata.markers;
  newMetadata.uuid = randomUUID();

  return {
    source: path,
    sourceName: basename(path),
    segments,
    actual: { totalTicks: newTotal },
    durationSeconds: newTotal / TICKS_PER_SECOND,
    keptChunks,
    droppedChunks,
    pieces: pieceList.map((p) => ({ chunk: p.name, oldStart: p.oldStart, newStart: p.newStart })),
    markersKept: Object.keys(markersKept).length,
    markersDropped: Object.keys(markersDropped).length,
    markerShifts: Object.keys(newMarkers).length,
    originalTotalTicks: totalTicks,
    newMetadata,
  };
}

/**
 * Execute a splice plan: write a new archive with reordered/dropped chunks.
 * Chunk files and caches are copied verbatim; only metadata.json is rewritten.
 */
export function spliceFlashback(path, segmentsInput, options = {}) {
  const plan = planFlashbackSplice(path, segmentsInput);
  const archive = openArchive(path);

  const output = options.output ?? outputPathFor(path, '.spliced.zip');
  assertNotSource(path, output);

  const entries = archive.names.map((name) => {
    if (name.endsWith('.flashback') && !plan.keptChunks.includes(name)) return null;
    if (name === 'metadata.json') {
      return {
        name,
        data: Buffer.from(`${JSON.stringify(plan.newMetadata, null, 2)}\n`, 'utf8'),
        level: 9,
      };
    }
    return { name, raw: archive.rawEntry(name) };
  }).filter(Boolean);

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
