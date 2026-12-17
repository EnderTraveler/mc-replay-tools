/**
 * Chat event extraction from Flashback game_packet actions.
 *
 * The first increment covers the clientbound `system_chat` packet, which is
 * how vanilla and common server software deliver player chat lines, join /
 * leave notices, death messages and command feedback. The payload is
 *   varint packetId, network-NBT chat component, bool isActionBar
 * and the text is produced by flattening the component's text/translate/with/
 * extra fields. Player list mutations (player_info / player_remove) and signed
 * `player_chat` packets are counted but not decoded yet.
 */

import { openArchive } from './zip.js';
import { scanChunkActions } from './flashback.js';
import { parseNetworkNbt } from './nbt.js';

/** Clientbound play packet ids by protocol (ghast-protocol 0.5.2 generated ids). */
const CHAT_PACKET_IDS = {
  775: { systemChat: 0x79, playerChat: 0x41 },
  776: { systemChat: 0x79, playerChat: 0x41 },
  777: { systemChat: 0x7c, playerChat: 0x42 },
};

function readVarint(buf, pos) {
  let value = 0;
  let shift = 0;
  for (;;) {
    if (pos >= buf.length) throw new RangeError('truncated packet id');
    const byte = buf[pos++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value >>> 0, pos];
    shift += 7;
    if (shift > 35) throw new RangeError('varint too long');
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

/**
 * Extract chat events from a Flashback replay without modifying it.
 *
 * @param {string} replayPath
 * @param {{fromTick?:number,toTick?:number,limit?:number,offset?:number}} [options]
 */
export function extractChatEvents(replayPath, options = {}) {
  const archive = openArchive(replayPath);
  if (archive.names.some((name) => name === 'metaData.json' || name.startsWith('recording.tmc'))) {
    throw new Error('chat event extraction currently supports Flashback replays only');
  }
  if (!archive.has('metadata.json')) throw new Error('not a Flashback replay: metadata.json is missing');
  const metadata = archive.readJson('metadata.json');
  const protocolVersion = Number(metadata.protocol_version);
  const ids = CHAT_PACKET_IDS[protocolVersion];
  if (!ids) {
    throw new Error(
      `chat decoding supports MC 26.1-26.3 (protocol 775-777); got protocol ${metadata.protocol_version ?? '?'}`,
    );
  }

  const fromTick = Number.isFinite(options.fromTick) ? Math.max(0, Math.floor(options.fromTick)) : 0;
  const toTick = Number.isFinite(options.toTick) ? Math.floor(options.toTick) : Infinity;
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset)) : 0;
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 100;

  const events = [];
  let tickBase = 0;
  let scannedChunks = 0;
  let skippedActionBars = 0;
  let malformedChatPackets = 0;
  let unsupportedPlayerChatPackets = 0;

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
      let packetId;
      let pos;
      try {
        [packetId, pos] = readVarint(payload, 0);
      } catch {
        malformedChatPackets += 1;
        continue;
      }
      if (packetId === ids.playerChat) {
        unsupportedPlayerChatPackets += 1;
        continue;
      }
      if (packetId !== ids.systemChat) continue;
      try {
        const { value, offset: afterNbt } = parseNetworkNbt(payload, pos);
        const isActionBar = payload[afterNbt] === 1;
        if (isActionBar) {
          skippedActionBars += 1;
          continue;
        }
        const tick = tickBase + localTick;
        if (tick < fromTick || tick > toTick) continue;
        const translationKey = value && typeof value.translate === 'string' ? value.translate : undefined;
        const translationArgs = translationKey && Array.isArray(value.with)
          ? value.with.map(chatComponentText)
          : undefined;
        events.push({
          type: 'chat',
          source: 'system_chat',
          tick,
          timeSeconds: tick / 20,
          chunk: chunkName,
          text: chatComponentText(value),
          ...(translationKey !== undefined ? { translationKey } : {}),
          ...(translationArgs !== undefined ? { translationArgs } : {}),
        });
      } catch {
        malformedChatPackets += 1;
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
    skippedActionBars,
    malformedChatPackets,
    unsupportedPlayerChatPackets,
  };
}

export { CHAT_PACKET_IDS };
