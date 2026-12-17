/**
 * Event extraction from Flashback game_packet actions.
 *
 * Decodes, for MC 26.1-26.3 (protocol 775-777):
 *   - system_chat  → chat events (player chat lines, join/leave notices,
 *                    death messages, command feedback; NBT chat component)
 *   - player_chat  → signed player chat (sender uuid, plain message, timestamp)
 *   - player_info  → player_list_add events when the ADD_PLAYER action bit is set
 *                    (the client's tab-list view; names are cached for later events)
 *   - player_remove → player_list_remove events
 *
 * All events carry the replay tick (1/20 s) and the chunk they came from.
 * Action-bar system_chat messages are skipped. Unknown component translation
 * keys fall back to `key[args]` text rather than invented localized wording.
 */

import { openArchive } from './zip.js';
import { scanChunkActions } from './flashback.js';
import { parseNetworkNbt } from './nbt.js';

/** Clientbound play packet ids by protocol (ghast-protocol 0.5.2 generated ids). */
const EVENT_PACKET_IDS = {
  775: { systemChat: 0x79, playerChat: 0x41, playerInfo: 0x46, playerRemove: 0x45 },
  776: { systemChat: 0x79, playerChat: 0x41, playerInfo: 0x46, playerRemove: 0x45 },
  777: { systemChat: 0x7c, playerChat: 0x42, playerInfo: 0x47, playerRemove: 0x46 },
};

/**
 * Little-endian LEB128 packet-field reader over a game_packet payload.
 * Bounds are checked on every field so a malformed packet only fails its own
 * decode and never reads outside the payload.
 */
class PacketReader {
  constructor(buffer, offset = 0) {
    this.buffer = buffer;
    this.offset = offset;
  }

  need(n, what) {
    if (!Number.isInteger(n) || n < 0 || this.offset + n > this.buffer.length) {
      throw new RangeError(`truncated ${what}`);
    }
  }

  u8() {
    this.need(1, 'u8');
    return this.buffer[this.offset++];
  }

  bool() {
    return this.u8() !== 0;
  }

  varint() {
    let value = 0;
    let shift = 0;
    for (;;) {
      this.need(1, 'varint');
      const byte = this.buffer[this.offset++];
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value >>> 0;
      shift += 7;
      if (shift > 35) throw new RangeError('varint too long');
    }
  }

  string(maxLength = 32767) {
    const length = this.varint();
    if (length > maxLength) throw new RangeError(`string too long (${length})`);
    this.need(length, 'string');
    const text = this.buffer.toString('utf8', this.offset, this.offset + length);
    this.offset += length;
    return text;
  }

  byteArray(maxLength = 1 << 20) {
    const length = this.varint();
    if (length > maxLength) throw new RangeError(`byte array too long (${length})`);
    this.need(length, 'byte array');
    const bytes = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return bytes;
  }

  uuid() {
    this.need(16, 'uuid');
    const hex = this.buffer.subarray(this.offset, this.offset + 16).toString('hex');
    this.offset += 16;
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  long() {
    this.need(8, 'i64');
    const value = this.buffer.readBigInt64BE(this.offset);
    this.offset += 8;
    return value;
  }

  nbt() {
    const { value, offset } = parseNetworkNbt(this.buffer, this.offset);
    this.offset = offset;
    return value;
  }
}

/**
 * Flatten a Minecraft chat component (NBT value) into display text.
 * Translation keys without a built-in mapping fall back to `key[arg1arg2...]`
 * so no localized wording is invented.
 */
export function chatComponentText(component) {
  if (component === null || component === undefined) return '';
  if (typeof component === 'string') return component;
  if (typeof component === 'number' || typeof component === 'boolean' || typeof component === 'bigint') {
    return String(component);
  }
  if (Array.isArray(component)) return component.map(chatComponentText).join('');
  if (typeof component !== 'object') return '';

  let out = '';
  if (typeof component.text === 'string') out += component.text;
  else if (typeof component.translate === 'string') {
    const args = Array.isArray(component.with) ? component.with.map(chatComponentText) : [];
    if (component.translate === 'chat.type.text' && args.length >= 2) out += `<${args[0]}> ${args[1]}`;
    else out += `${component.translate}${args.length ? `[${args.join('')}]` : ''}`;
  } else if (typeof component[''] === 'string') out += component[''];

  if (component.extra !== undefined) out += chatComponentText(component.extra);
  return out;
}

function orderedChunks(archive, metadata) {
  const declared = Object.keys(metadata?.chunks ?? {});
  const present = archive.names.filter((name) => name.endsWith('.flashback'));
  const ordered = declared.filter((name) => present.includes(name));
  for (const name of present) if (!ordered.includes(name)) ordered.push(name);
  return ordered;
}

/** Decode signed player_chat up to plainMessage/timestamp (trailing signing fields are not needed). */
function decodePlayerChat(payload, offset, playerNames) {
  const r = new PacketReader(payload, offset);
  r.varint(); // globalIndex
  const senderUuid = r.uuid();
  r.varint(); // index
  if (r.bool()) r.byteArray(256); // signature
  const plainMessage = r.string(32767);
  let timestamp = null;
  try {
    timestamp = Number(r.long());
  } catch {
    /* timestamp is optional for our purposes */
  }
  const senderName = playerNames.get(senderUuid) ?? null;
  return {
    type: 'chat',
    source: 'player_chat',
    text: `<${senderName ?? senderUuid}> ${plainMessage}`,
    plainMessage,
    senderUuid,
    senderName,
    timestamp,
  };
}

/** Decode player_info; emits ADD_PLAYER entries and caches UUID → name for other events. */
function decodePlayerInfo(payload, offset, playerNames) {
  const r = new PacketReader(payload, offset);
  const action = r.u8();
  const count = r.varint();
  if (count > 10000) throw new RangeError(`implausible player_info count ${count}`);
  const events = [];
  for (let i = 0; i < count; i += 1) {
    const uuid = r.uuid();
    let name = null;
    if (action & 1) { // add_player: GameProfileNameProp { name, properties[] }
      name = r.string(64);
      const properties = r.varint();
      if (properties > 1000) throw new RangeError(`implausible profile property count ${properties}`);
      for (let p = 0; p < properties; p += 1) {
        r.string(); // property name
        r.string(); // property value
        if (r.bool()) r.string(); // optional signature
      }
    }
    if (action & 2) { // initialize_chat: Option<Option<ChatSession>>
      if (r.bool()) {
        r.uuid(); // session uuid
        r.long(); // expire time
        r.byteArray(); // public key bytes
        r.byteArray(); // key signature bytes
      }
    }
    if (action & 4) r.varint(); // update_game_mode
    if (action & 8) r.bool(); // update_listed
    if (action & 16) r.varint(); // update_latency
    if (action & 32) { // update_display_name: Option<Option<AnonNbt>>
      if (r.bool()) r.nbt();
    }
    if (action & 64) r.varint(); // update_list_order
    if (action & 128) r.bool(); // update_hat
    if (name !== null) {
      playerNames.set(uuid, name);
      if (action & 1) {
        events.push({
          type: 'player_list_add',
          uuid,
          name,
          text: `+ ${name}`,
        });
      }
    }
  }
  return events;
}

function decodePlayerRemove(payload, offset, playerNames) {
  const r = new PacketReader(payload, offset);
  const count = r.varint();
  if (count > 10000) throw new RangeError(`implausible player_remove count ${count}`);
  const events = [];
  for (let i = 0; i < count; i += 1) {
    const uuid = r.uuid();
    const name = playerNames.get(uuid) ?? null;
    playerNames.delete(uuid);
    events.push({
      type: 'player_list_remove',
      uuid,
      name,
      text: `- ${name ?? uuid}`,
    });
  }
  return events;
}

/**
 * Extract chat and player-list events from a Flashback replay without modifying it.
 *
 * @param {string} replayPath
 * @param {{fromTick?:number,toTick?:number,limit?:number,offset?:number,includePlayers?:boolean}} [options]
 */
export function extractEvents(replayPath, options = {}) {
  const archive = openArchive(replayPath);
  if (archive.names.some((name) => name === 'metaData.json' || name.startsWith('recording.tmc'))) {
    throw new Error('event extraction currently supports Flashback replays only');
  }
  if (!archive.has('metadata.json')) throw new Error('not a Flashback replay: metadata.json is missing');
  const metadata = archive.readJson('metadata.json');
  const protocolVersion = Number(metadata.protocol_version);
  const ids = EVENT_PACKET_IDS[protocolVersion];
  if (!ids) {
    throw new Error(
      `event decoding supports MC 26.1-26.3 (protocol 775-777); got protocol ${metadata.protocol_version ?? '?'}`,
    );
  }

  const fromTick = Number.isFinite(options.fromTick) ? Math.max(0, Math.floor(options.fromTick)) : 0;
  const toTick = Number.isFinite(options.toTick) ? Math.floor(options.toTick) : Infinity;
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset)) : 0;
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 100;
  const includePlayers = options.includePlayers !== false;
  const playerNames = new Map();

  const events = [];
  const counts = { chat: 0, player_list_add: 0, player_list_remove: 0 };
  let tickBase = 0;
  let scannedChunks = 0;
  let skippedActionBars = 0;
  let malformedChatPackets = 0;
  let malformedPlayerListPackets = 0;
  let playerChatPackets = 0;

  const pushEvents = (list) => {
    for (const event of list) {
      if (event.tick < fromTick || event.tick > toTick) continue;
      events.push(event);
      counts[event.type] = (counts[event.type] ?? 0) + 1;
    }
  };

  for (const chunkName of orderedChunks(archive, metadata)) {
    const bytes = archive.read(chunkName);
    const scan = scanChunkActions(bytes, { includeOffsets: true });
    let localTick = 0;
    for (const action of scan.actions) {
      if (action.short === 'next_tick') {
        localTick += 1;
        continue;
      }
      if (action.short !== 'game_packet') continue;
      const payload = bytes.subarray(action.offset, action.end);
      const r = new PacketReader(payload, 0);
      let packetId;
      let pos;
      try {
        packetId = r.varint();
        pos = r.offset;
      } catch {
        malformedChatPackets += 1;
        continue;
      }
      const tick = tickBase + localTick;
      const base = { tick, timeSeconds: tick / 20, chunk: chunkName };

      if (packetId === ids.systemChat) {
        try {
          const { value, offset: afterNbt } = parseNetworkNbt(payload, pos);
          const isActionBar = payload[afterNbt] === 1;
          if (isActionBar) {
            skippedActionBars += 1;
            continue;
          }
          const translationKey = value && typeof value.translate === 'string' ? value.translate : undefined;
          const translationArgs = translationKey && Array.isArray(value.with)
            ? value.with.map(chatComponentText)
            : undefined;
          pushEvents([{
            ...base,
            type: 'chat',
            source: 'system_chat',
            text: chatComponentText(value),
            ...(translationKey !== undefined ? { translationKey } : {}),
            ...(translationArgs !== undefined ? { translationArgs } : {}),
          }]);
        } catch {
          malformedChatPackets += 1;
        }
      } else if (packetId === ids.playerChat) {
        playerChatPackets += 1;
        try {
          pushEvents([{ ...base, ...decodePlayerChat(payload, pos, playerNames) }]);
        } catch {
          malformedChatPackets += 1;
        }
      } else if (includePlayers && packetId === ids.playerInfo) {
        try {
          pushEvents(decodePlayerInfo(payload, pos, playerNames).map((event) => ({ ...base, ...event })));
        } catch {
          malformedPlayerListPackets += 1;
        }
      } else if (includePlayers && packetId === ids.playerRemove) {
        try {
          pushEvents(decodePlayerRemove(payload, pos, playerNames).map((event) => ({ ...base, ...event })));
        } catch {
          malformedPlayerListPackets += 1;
        }
      }
    }
    tickBase += scan.ticks;
    scannedChunks += 1;
  }

  return {
    kind: 'flashback',
    protocolVersion,
    totalTicks: tickBase,
    scannedChunks,
    total: events.length,
    offset,
    limit,
    truncated: offset + limit < events.length,
    events: events.slice(offset, offset + limit),
    counts,
    skippedActionBars,
    malformedChatPackets,
    malformedPlayerListPackets,
    playerChatPackets,
  };
}

/** Backwards-compatible chat-only wrapper (player-list events excluded). */
export function extractChatEvents(replayPath, options = {}) {
  return extractEvents(replayPath, { ...options, includePlayers: false });
}

export { EVENT_PACKET_IDS, PacketReader };
