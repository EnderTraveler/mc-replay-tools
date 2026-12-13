/**
 * Marker editing for Flashback replays.
 *
 * Markers live in metadata.json under `markers`, keyed by tick, with the
 * structure confirmed from a real recording:
 *
 *     "109": { "colour": 11141290, "description": "Changed Dimension" }
 *
 * The four safety rules for writing (the "military rules"):
 *   1. Pre-write snapshot: copy the archive to .agent-backup before touching it.
 *   2. Schema validation: reject markers that do not match the observed shape.
 *   3. Post-write verification: re-open the output, re-parse, compare.
 *   4. Never in place: the original file is only replaced after the new archive
 *      fully parses; the backup always exists until then.
 *
 * Everything else in the archive is copied verbatim (raw compressed bytes),
 * so a marker edit is byte-identical to the source except metadata.json.
 */

import { copyFileSync, existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { openArchive, buildZip } from './zip.js';

const MARKER_FIELDS = ['colour', 'description'];

/** Validate one marker against the observed real-world shape. */
function validateMarker(marker) {
  if (marker === null || typeof marker !== 'object' || Array.isArray(marker)) {
    return 'marker must be an object';
  }
  for (const key of Object.keys(marker)) {
    if (!MARKER_FIELDS.includes(key)) {
      return `unknown marker field "${key}" (allowed: ${MARKER_FIELDS.join(', ')})`;
    }
  }
  if (marker.description !== undefined && typeof marker.description !== 'string') {
    return 'description must be a string';
  }
  if (marker.colour !== undefined) {
    if (!Number.isInteger(marker.colour) || marker.colour < 0 || marker.colour > 0xffffff) {
      return 'colour must be an integer in 0..0xffffff';
    }
  }
  return null;
}

/** Build the output file name for a marker backup. */
function backupPathFor(path) {
  return join(dirname(path), `${basename(path)}.agent-backup`);
}

/**
 * Apply marker operations to a replay, honoring the four safety rules.
 *
 * @param {string} path archive path
 * @param {object} ops
 * @param {Array<{tick:number, colour?:number, description:string}>} [ops.set]
 *     add or overwrite markers at these ticks
 * @param {number[]} [ops.delete] ticks to remove
 * @param {string} [ops.output] write elsewhere instead of replacing in place
 */
export function editMarkers(path, ops = {}) {
  const { set = [], delete: del = [] } = ops;
  if (set.length === 0 && del.length === 0) {
    throw new Error('no operations given: pass set[] and/or delete[]');
  }
  for (const tick of del) {
    if (!Number.isInteger(tick) || tick < 0) return void 0;
  }
  for (const item of set) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('each set[] entry must be an object like {tick, description, colour?}');
    }
    const { tick, colour, description, ...rest } = item;
    if (Object.keys(rest).length > 0) {
      throw new Error(`unknown marker field(s) "${Object.keys(rest).join(', ')}" (allowed: tick, colour, description)`);
    }
    const problem = validateMarker({ colour, description });
    if (problem) throw new Error(`invalid marker at tick ${tick}: ${problem}`);
    if (!Number.isInteger(tick) || tick < 0) {
      throw new Error(`marker tick must be a non-negative integer, got ${tick}`);
    }
  }
  for (const tick of del) {
    if (!Number.isInteger(tick) || tick < 0) {
      throw new Error(`delete tick must be a non-negative integer, got ${tick}`);
    }
  }

  const archive = openArchive(path);
  const metadata = archive.readJson('metadata.json');
  if (!metadata || !metadata.chunks) {
    throw new Error('not a Flashback replay: metadata.json has no chunk table');
  }

  const totalTicks = metadata.total_ticks
    ?? Object.values(metadata.chunks).reduce((sum, c) => sum + (c.duration ?? 0), 0);
  const markers = { ...(metadata.markers ?? {}) };

  const applied = { set: [], delete: [] };
  for (const tick of del) {
    const key = String(tick);
    if (!(key in markers)) {
      throw new Error(`no marker at tick ${tick} (existing: ${Object.keys(markers).slice(0, 10).join(', ')})`);
    }
    delete markers[key];
    applied.delete.push(tick);
  }
  for (const item of set) {
    if (item.tick > totalTicks) {
      throw new Error(`tick ${item.tick} is beyond the replay end (${totalTicks})`);
    }
    const key = String(item.tick);
    const previous = markers[key];
    markers[key] = {
      ...(previous ?? {}),
      ...(item.description !== undefined ? { description: item.description } : {}),
      ...(item.colour !== undefined ? { colour: item.colour } : {}),
      ...(previous === undefined && item.colour === undefined ? { colour: 0xff0000 } : {}),
    };
    applied.set.push({ tick: item.tick, replaced: previous !== undefined });
  }

  // Verify the new metadata parses back to exactly what we intend.
  const rebuilt = JSON.parse(JSON.stringify({ ...metadata, markers }));
  if (JSON.stringify(rebuilt.markers) !== JSON.stringify(markers)) {
    throw new Error('internal error: marker round-trip mismatch');
  }

  const newMetadata = { ...metadata, markers };

  // Build the new archive: only metadata.json differs.
  const entries = archive.names.map((name) => name === 'metadata.json'
    ? { name, data: Buffer.from(`${JSON.stringify(newMetadata, null, 2)}\n`, 'utf8'), level: 9 }
    : { name, raw: archive.rawEntry(name), size: archive.entry(name).size });
  const buffer = buildZip(entries);

  // Default: edit IN PLACE with a .agent-backup snapshot. Passing `output`
  // writes a new file instead and skips the backup (the original stays).
  const output = ops.output ?? path;
  const inPlace = output === path;

  // Rule 1: snapshot before any destructive step.
  const backup = backupPathFor(path);
  if (inPlace) copyFileSync(path, backup);

  // Rule 3 (part 1): write to a temp name first and re-parse it.
  const staging = inPlace
    ? join(dirname(path), `.${basename(path)}.agent-staging`)
    : output;
  writeFileSync(staging, buffer);

  try {
    const verify = openArchive(staging).readJson('metadata.json');
    if (JSON.stringify(verify.markers) !== JSON.stringify(markers)) {
      throw new Error('post-write verification failed: markers do not round-trip');
    }
    if (verify.total_ticks !== metadata.total_ticks) {
      throw new Error('post-write verification failed: total_ticks changed');
    }
  } catch (error) {
    unlinkSync(staging);
    throw error;
  }

  if (inPlace) {
    // Rule 4: atomic-ish swap only after verification; backup stays on disk.
    renameSync(staging, output);
  }

  return {
    path,
    output,
    backup: inPlace ? backup : null,
    applied,
    markers: Object.keys(markers).length,
    markersBefore: Object.keys(metadata.markers ?? {}).length,
    outputBytes: buffer.length,
    sourceBytes: archive.buffer.length,
  };
}
