/**
 * Flashback replay format reader.
 *
 * A Flashback replay is a ZIP (usually named *.zip or *.flashback) containing:
 *   metadata.json            -- FlashbackMeta (uuid/name/total_ticks/markers/chunks/...)
 *   c<N>.flashback           -- one chunk per entry, a ReplayWriter byte stream
 *   icon.png                 -- thumbnail (optional)
 *   level_chunk_cache        -- block cache for offline viewing (optional)
 *   level_chunk_caches/<n>   -- split block caches (optional)
 *
 * Chunk stream layout (com.moulberry.flashback.io.ReplayWriter):
 *   int32  magic (0xD780E884)
 *   varint actionCount, then actionCount x Identifier(name)
 *   int32  snapshotSize, then snapshotSize bytes of snapshot actions
 *   ...    action stream: varint actionId, int32 byteLength, byteLength bytes
 *
 * Actions observed in the wild: next_tick, game_packet, move_entities,
 * level_chunk_cached, accurate_player_position_optional, real_time_clock_optional,
 * pov_changes_optional, simple_voice_chat_sound_optional, configuration_packet,
 * create_local_player.
 */

import { openSync, readSync, closeSync, readFileSync, existsSync, statSync } from 'node:fs';

export const FLASHBACK_MAGIC = 0xd780e884;

/** Default action name table used when a chunk header cannot be parsed. */
export const KNOWN_ACTIONS = [
  'flashback:action/simple_voice_chat_sound_optional',
  'flashback:action/next_tick',
  'flashback:action/game_packet',
  'flashback:action/configuration_packet',
  'flashback:action/create_local_player',
  'flashback:action/move_entities',
  'flashback:action/level_chunk_cached',
  'flashback:action/accurate_player_position_optional',
  'flashback:action/real_time_clock_optional',
  'flashback:action/pov_changes_optional',
];

/** Human-readable short name for an action identifier. */
export function shortActionName(identifier) {
  if (typeof identifier !== 'string') return String(identifier);
  const slash = identifier.lastIndexOf('/');
  return slash >= 0 ? identifier.slice(slash + 1) : identifier;
}

/**
 * Cursor over a Buffer with Minecraft's primitive encodings.
 * Minecraft writes big-endian ints and LEB128-style varints.
 */
class Cursor {
  constructor(buffer, offset = 0) {
    this.buffer = buffer;
    this.offset = offset;
  }

  get remaining() {
    return this.buffer.length - this.offset;
  }

  require(n, what) {
    if (this.offset + n > this.buffer.length) {
      throw new RangeError(
        `truncated read of ${what}: need ${n} byte(s) at ${this.offset}, only ${this.remaining} left`,
      );
    }
  }

  int32() {
    this.require(4, 'int32');
    const value = this.buffer.readInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  varint() {
    let value = 0;
    let shift = 0;
    for (;;) {
      this.require(1, 'varint');
      const byte = this.buffer[this.offset++];
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value >>> 0;
      shift += 7;
      if (shift > 35) throw new RangeError('varint is too long');
    }
  }

  /** Minecraft Identifier: varint length + UTF-8 bytes. */
  identifier() {
    const length = this.varint();
    this.require(length, 'identifier');
    const text = this.buffer.toString('utf8', this.offset, this.offset + length);
    this.offset += length;
    return text;
  }
}

/**
 * Parse the header of a Flashback chunk stream and return the action table
 * plus the byte ranges of the snapshot and action sections.
 */
export function readChunkHeader(buffer) {
  const cursor = new Cursor(buffer);
  const magic = cursor.int32();
  if ((magic >>> 0) !== FLASHBACK_MAGIC) {
    throw new Error(
      `bad Flashback magic: 0x${(magic >>> 0).toString(16)} (expected 0x${FLASHBACK_MAGIC.toString(16)})`,
    );
  }

  const actionCount = cursor.varint();
  if (actionCount > 4096) throw new Error(`implausible action count: ${actionCount}`);
  const actions = [];
  for (let i = 0; i < actionCount; i += 1) actions.push(cursor.identifier());

  const snapshotSize = cursor.int32();
  if (snapshotSize < 0) throw new Error(`negative snapshot size: ${snapshotSize}`);
  const snapshotStart = cursor.offset;
  cursor.require(snapshotSize, 'snapshot section');
  const actionStart = snapshotStart + snapshotSize;

  return {
    magic: magic >>> 0,
    actions,
    snapshotStart,
    snapshotSize,
    actionStart,
    totalSize: buffer.length,
  };
}

/**
 * Walk every action in a chunk and return the ordered stream plus a histogram.
 *
 * @param {Buffer} buffer raw chunk bytes
 * @param {{ includeOffsets?: boolean, maxActions?: number }} [options]
 */
export function scanChunkActions(buffer, options = {}) {
  const header = readChunkHeader(buffer);
  const { includeOffsets = false, maxActions = Infinity } = options;

  const histogram = new Map();
  const actions = [];
  let ticks = 0;
  let cursor = new Cursor(buffer, header.actionStart);
  let index = 0;

  while (cursor.remaining > 0) {
    const actionId = cursor.varint();
    const length = cursor.int32();
    if (length < 0) {
      throw new Error(`negative action length ${length} for action ${actionId} at ${cursor.offset - 4}`);
    }
    const payloadStart = cursor.offset;
    cursor.require(length, `payload of action ${actionId}`);

    const name = header.actions[actionId] ?? `unknown#${actionId}`;
    const short = shortActionName(name);
    histogram.set(short, (histogram.get(short) ?? 0) + 1);
    if (short === 'next_tick') ticks += 1;

    if (index < maxActions) {
      const entry = { index, id: actionId, name, short, length };
      if (includeOffsets) {
        entry.offset = payloadStart;
        entry.end = payloadStart + length;
      }
      actions.push(entry);
    }

    cursor.offset = payloadStart + length;
    index += 1;
  }

  return {
    header,
    actions,
    actionCount: index,
    ticks,
    histogram: Object.fromEntries([...histogram.entries()].sort((a, b) => b[1] - a[1])),
    snapshotActions: countSnapshotActions(buffer, header),
  };
}

/** Count the actions stored in the snapshot section (the initial world state). */
function countSnapshotActions(buffer, header) {
  const histogram = {};
  let cursor = new Cursor(buffer, header.snapshotStart);
  const end = header.snapshotStart + header.snapshotSize;
  while (cursor.offset < end) {
    const actionId = cursor.varint();
    const length = cursor.int32();
    const name = shortActionName(header.actions[actionId] ?? `unknown#${actionId}`);
    histogram[name] = (histogram[name] ?? 0) + 1;
    cursor.offset += length;
  }
  return histogram;
}

/** Group action indexes into ticks: everything between two next_tick markers. */
export function groupIntoTicks(actions) {
  const ticks = [];
  let current = [];
  for (const action of actions) {
    if (action.short === 'next_tick') {
      ticks.push(current);
      current = [];
    } else {
      current.push(action);
    }
  }
  if (current.length > 0) ticks.push(current);
  return ticks;
}

/** Read a whole file into a Buffer. */
export function readBuffer(path) {
  return readFileSync(path);
}

export { Cursor };
