/**
 * Regression tests on synthetic Flashback replays (no real recordings needed).
 *
 * The fixture ZIP is written by a tiny independent store-only writer below, so
 * the reader is not tested against the library's own writer. The library writer
 * is then exercised via trim / marker / splice and re-read.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import http from 'node:http';

import { crc32, buildZip, readZipEntries, openArchive } from '../lib/zip.js';
import { analyzeReplay, inspectChunk } from '../lib/replay.js';
import { trimFlashback } from '../lib/trim.js';
import { editMarkers } from '../lib/markers.js';
import { spliceFlashback } from '../lib/splice.js';
import { scanBlocks, decodeChunkPacket, loadBlockTable, stateToName } from '../lib/blocks.js';
import { writeKeyframes, writeExportRange } from '../lib/editor-state.js';
import { outputPathFor } from '../lib/output.js';
import { extractEvents, extractChatEvents, chatComponentText } from '../lib/events.js';
import { planVideoExport } from '../lib/export.js';
import { callFlashback } from '../lib/flashback-bridge.js';

// ── synthetic Flashback fixture ────────────────────────────────────────────

function u32be(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}

function varint(value) {
  let v = value >>> 0;
  const bytes = [];
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

/** Encode one 26.x paletted container (see lib/blocks.js header). */
function palettedContainer({ bits, entries, single, palette, values }) {
  const parts = [Buffer.from([bits])];
  if (bits === 0) {
    parts.push(varint(single));
    return Buffer.concat(parts);
  }
  if (palette) {
    parts.push(varint(palette.length));
    for (const id of palette) parts.push(varint(id));
  }
  const storageBits = bits <= 4 ? 4 : bits;
  const perLong = Math.floor(64 / storageBits);
  const longs = new Array(Math.ceil(entries / perLong)).fill(0n);
  for (let i = 0; i < entries; i += 1) {
    longs[Math.floor(i / perLong)] |= BigInt(values[i]) << BigInt((i % perLong) * storageBits);
  }
  const data = Buffer.alloc(longs.length * 8);
  longs.forEach((long, i) => data.writeBigUInt64BE(long, i * 8));
  parts.push(data);
  return Buffer.concat(parts);
}

function chunkPacket({ x, z, sections }) {
  const parts = [varint(46), u32be(x), u32be(z), varint(0)]; // id, x, z, 0 heightmaps
  const data = Buffer.concat(sections.map((section) => {
    const head = Buffer.alloc(4);
    head.writeInt16BE(section.blockCount, 0);
    head.writeInt16BE(section.fluidCount ?? 0, 2);
    return Buffer.concat([
      head,
      palettedContainer({ bits: section.blockBits, entries: 4096, ...section.blocks }),
      palettedContainer({ bits: 0, entries: 64, single: section.biome ?? 0 }),
    ]);
  }));
  parts.push(varint(data.length), data);
  return Buffer.concat(parts);
}

/** Minimal store-only ZIP writer, independent of lib/zip.js's buildZip. */
function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(0, 42); // patched below with the real offset
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

const ACTION_NAMES = [
  'flashback:action/next_tick',
  'flashback:action/game_packet',
  'flashback:action/create_local_player',
];

function flashbackChunk(ticks) {
  const parts = [u32be(0xd780e884), Buffer.from([ACTION_NAMES.length])];
  for (const action of ACTION_NAMES) {
    const raw = Buffer.from(action, 'utf8');
    parts.push(Buffer.from([raw.length]), raw);
  }
  // snapshot: one create_local_player action with a 2-byte dummy payload
  const snapshot = Buffer.concat([Buffer.from([2]), u32be(2), Buffer.from('{}')]);
  parts.push(u32be(snapshot.length), snapshot);
  for (let i = 0; i < ticks; i += 1) {
    parts.push(Buffer.from([0]), u32be(0)); // next_tick
    if (i % 100 === 0) {
      parts.push(Buffer.from([1]), u32be(4), Buffer.from([1, 2, 3, 4])); // game_packet
    }
  }
  return Buffer.concat(parts);
}

/** Same chunk stream as flashbackChunk, with extra game_packet payloads at chosen ticks. */
function flashbackChunkWithPackets(ticks, packetsAtTick) {
  const parts = [u32be(0xd780e884), Buffer.from([ACTION_NAMES.length])];
  for (const action of ACTION_NAMES) {
    const raw = Buffer.from(action, 'utf8');
    parts.push(Buffer.from([raw.length]), raw);
  }
  const snapshot = Buffer.concat([Buffer.from([2]), u32be(2), Buffer.from('{}')]);
  parts.push(u32be(snapshot.length), snapshot);
  for (let i = 0; i < ticks; i += 1) {
    parts.push(Buffer.from([0]), u32be(0)); // next_tick
    for (const payload of packetsAtTick(i) ?? []) {
      parts.push(Buffer.from([1]), u32be(payload.length), payload); // game_packet
    }
  }
  return Buffer.concat(parts);
}

function nbtString(value) {
  const bytes = Buffer.from(value, 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length, 0);
  return Buffer.concat([length, bytes]);
}

/** Network-NBT chat component: {text: "..."} (root compound, unnamed). */
function nbtTextComponent(text) {
  return Buffer.concat([
    Buffer.from([10, 8]), nbtString('text'), nbtString(text), Buffer.from([0]),
  ]);
}

/** 3 chunks × 6000 ticks = 18000 ticks, markers at 100 / 6100 / 12100. */
function makeFixture() {
  const counts = [6000, 6000, 6000];
  const metadata = {
    uuid: '00000000-0000-4000-8000-000000000001',
    name: 'synthetic-review-sample',
    version_string: '26.3',
    data_version: 1,
    protocol_version: 777,
    world_name: 'synthetic',
    total_ticks: 18000,
    chunks: Object.fromEntries(counts.map((duration, i) => [
      `c${i}.flashback`, { duration, forcePlaySnapshot: false },
    ])),
    markers: {
      100: { colour: 11141290, description: 'first' },
      6100: { colour: 255, description: 'second' },
      12100: { colour: 65280, description: 'third' },
    },
    modVersions: {},
  };
  return storedZip([
    { name: 'metadata.json', data: JSON.stringify(metadata) },
    ...counts.map((ticks, i) => ({ name: `c${i}.flashback`, data: flashbackChunk(ticks) })),
  ]);
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mc-replay-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFixture(t, name = 'sample.zip') {
  const dir = tempDir(t);
  const path = join(dir, name);
  writeFileSync(path, makeFixture());
  return { dir, path };
}

async function callRoute(handler, { method = 'GET', url, body, rawBody } = {}) {
  const chunks = [];
  if (rawBody !== undefined) chunks.push(Buffer.from(rawBody));
  else if (body !== undefined) chunks.push(Buffer.from(JSON.stringify(body)));
  let sent = false;
  const req = new Readable({
    read() {
      if (sent) return;
      sent = true;
      for (const chunk of chunks) this.push(chunk);
      this.push(null);
    },
  });
  req.method = method;
  req.url = url;
  let status = 500;
  const output = [];
  const res = {
    writeHead(code) { status = code; },
    end(data) { if (data !== undefined) output.push(Buffer.isBuffer(data) ? data : Buffer.from(data)); },
  };
  await handler(req, res);
  const text = Buffer.concat(output).toString('utf8');
  return { status, body: text ? JSON.parse(text) : null };
}

// ── tests ──────────────────────────────────────────────────────────────────

test('plugin entry imports cleanly (zip writer exports are present)', async () => {
  const mod = await import('../index.js');
  assert.equal(mod.name, 'mc-replay-tools');
  assert.equal(typeof mod.apply, 'function');
  assert.ok(mod.inject.includes('tools'));
  assert.equal(typeof buildZip, 'function');
});

test('apply registers all ten tools and the tool wrappers work end to end', async (t) => {
  const { dir, path } = writeFixture(t);
  const mod = await import('../index.js');
  const tools = [];
  const routes = [];
  const skills = [];
  const ctx = {
    tools: { register(definition) { tools.push(definition); return () => {}; } },
    webServer: { register(definition) { routes.push(definition); return () => {}; } },
    skills: { register(definition) { skills.push(definition); return () => {}; } },
    effect(fn) { return fn(); },
    get() { return undefined; },
  };
  mod.apply(ctx);

  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'mc_replay_blocks', 'mc_replay_camera', 'mc_replay_chunk', 'mc_replay_events',
    'mc_replay_export', 'mc_replay_find', 'mc_replay_inspect', 'mc_replay_marker', 'mc_replay_splice',
    'mc_replay_trim',
  ]);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, '/api/mc-replay');
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, 'mc-replay');

  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  const found = await byName.mc_replay_find.execute({ roots: dir });
  assert.equal(found.count, 1);
  const inspected = await byName.mc_replay_inspect.execute({ path });
  assert.equal(inspected.ok, true);
  assert.match(inspected.message, /Flashback replay/);
  const fastInspect = await byName.mc_replay_inspect.execute({ path, scanChunks: false });
  assert.equal(fastInspect.ok, true);
  assert.match(fastInspect.message, /scan skipped/);
  assert.doesNotMatch(fastInspect.message, /FAILED/);
  const detail = await byName.mc_replay_chunk.execute({ path, chunk: 'c0.flashback', maxActions: 10 });
  assert.equal(detail.ok, true);
  assert.equal(detail.detail.ticks, 6000);
  const preview = await byName.mc_replay_trim.execute({ path, fromTick: 0, toTick: 6000, execute: false });
  assert.equal(preview.ok, true);
  assert.equal(preview.plan.keptChunks.length, 1);
  const trim = await byName.mc_replay_trim.execute({
    path, fromTick: 0, toTick: 6000, output: join(dir, 'tool-trim.zip'),
  });
  assert.equal(trim.ok, true);
  assert.ok(existsSync(trim.result.output));
  const splice = await byName.mc_replay_splice.execute({
    path,
    segments: JSON.stringify([{ fromTick: 0, toTick: 6000 }]),
    output: join(dir, 'tool-splice.zip'),
  });
  assert.equal(splice.ok, true);
  assert.ok(existsSync(splice.result.output));
  const marker = await byName.mc_replay_marker.execute({
    path, set: JSON.stringify([{ tick: 777, description: 'tool wrapper' }]),
  });
  assert.equal(marker.ok, true);
  assert.match(marker.message, /Markers updated/);
  const events = await byName.mc_replay_events.execute({ path });
  assert.equal(events.ok, true);
  assert.equal(events.result.total, 0);
});

test('REST routes validate input and return JSON errors instead of throwing', async (t) => {
  const { dir, path } = writeFixture(t);
  const mod = await import('../index.js');
  const routes = [];
  const ctx = {
    tools: { register() { return () => {}; } },
    webServer: { register(definition) { routes.push(definition); return () => {}; } },
    skills: { register() { return () => {}; } },
    effect(fn) { return fn(); },
    get() { return undefined; },
  };
  mod.apply(ctx);
  const handler = routes[0].handler;
  const q = encodeURIComponent(path);

  const noPath = await callRoute(handler, { url: '/api/mc-replay/analyze' });
  assert.equal(noPath.status, 400);
  const missing = await callRoute(handler, { url: '/api/mc-replay/analyze?path=' + encodeURIComponent(join(dir, 'nope.zip')) });
  assert.equal(missing.status, 404);
  const directory = await callRoute(handler, { url: '/api/mc-replay/analyze?path=' + encodeURIComponent(dir) });
  assert.equal(directory.status, 400);

  const okAnalyze = await callRoute(handler, { url: `/api/mc-replay/analyze?path=${q}&fast=1` });
  assert.equal(okAnalyze.status, 200);
  assert.equal(okAnalyze.body.analysis.kind, 'flashback');

  const events = await callRoute(handler, { url: `/api/mc-replay/events?path=${q}&limit=10` });
  assert.equal(events.status, 200);
  assert.equal(events.body.result.total, 0);
  assert.equal(events.body.result.protocolVersion, 777);
  const badEvents = await callRoute(handler, { url: `/api/mc-replay/events?path=${q}&limit=abc` });
  assert.equal(badEvents.status, 400);

  const badFrom = await callRoute(handler, { url: `/api/mc-replay/trim-plan?path=${q}&from=abc` });
  assert.equal(badFrom.status, 400);
  const emptyRange = await callRoute(handler, { url: `/api/mc-replay/trim-plan?path=${q}&from=1000&to=100` });
  assert.equal(emptyRange.status, 400);
  const preview = await callRoute(handler, { url: `/api/mc-replay/trim-plan?path=${q}&from=0&to=6000` });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.plan.keptChunks, ['c0.flashback']);

  const badJson = await callRoute(handler, { method: 'POST', url: '/api/mc-replay/trim', rawBody: '{bad' });
  assert.equal(badJson.status, 400);
  const notObject = await callRoute(handler, { method: 'POST', url: '/api/mc-replay/trim', body: [1, 2] });
  assert.equal(notObject.status, 400);
  const sameOutput = await callRoute(handler, {
    method: 'POST', url: '/api/mc-replay/trim', body: { path, fromTick: 0, toTick: 6000, output: path },
  });
  assert.equal(sameOutput.status, 400);
  assert.match(sameOutput.body.error, /refusing to overwrite the source replay/);

  const trimOut = join(dir, 'rest-trim.zip');
  const trim = await callRoute(handler, {
    method: 'POST', url: '/api/mc-replay/trim', body: { path, fromTick: 0, toTick: 6000, output: trimOut },
  });
  assert.equal(trim.status, 200);
  assert.equal(trim.body.ok, true);
  assert.ok(existsSync(trimOut));

  const badMarkers = await callRoute(handler, {
    method: 'POST', url: '/api/mc-replay/markers', body: { path, set: 'not-an-array' },
  });
  assert.equal(badMarkers.status, 400);
  const markerOut = join(dir, 'rest-marker.zip');
  const marker = await callRoute(handler, {
    method: 'POST', url: '/api/mc-replay/markers',
    body: { path, set: [{ tick: 5, description: 'rest' }], output: markerOut },
  });
  assert.equal(marker.status, 200);
  assert.equal(analyzeReplay(markerOut).metadata.markers['5'].description, 'rest');

  const badSegments = await callRoute(handler, { url: `/api/mc-replay/splice-plan?path=${q}&segments=not-json` });
  assert.equal(badSegments.status, 400);
  const overlap = await callRoute(handler, {
    url: `/api/mc-replay/splice-plan?path=${q}&segments=${encodeURIComponent(JSON.stringify([
      { fromTick: 0, toTick: 6000 }, { fromTick: 3000, toTick: 12000 },
    ]))}`,
  });
  assert.equal(overlap.status, 400);
  const splice = await callRoute(handler, {
    method: 'POST', url: '/api/mc-replay/splice', body: { path, segments: [{ fromTick: 0, toTick: 6000 }] },
  });
  assert.equal(splice.status, 200);

  const badRoot = await callRoute(handler, { url: '/api/mc-replay/find?root=' + encodeURIComponent(path) });
  assert.equal(badRoot.status, 400);
  const missingRoot = await callRoute(handler, { url: '/api/mc-replay/find?root=' + encodeURIComponent(join(dir, 'nope')) });
  assert.equal(missingRoot.status, 404);
});

test('CRC32 known vector and ZIP write/read round-trip with verbatim raw entries', (t) => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);

  const { dir, path: zipPath } = writeFixture(t);
  const source = openArchive(zipPath);
  const sourceChunk = source.rawEntry('c0.flashback');
  const sourceRawBytes = Buffer.from(sourceChunk.data);

  const rebuilt = buildZip([
    { name: 'note.txt', data: 'hello ✓' },
    { name: 'c0.flashback', raw: sourceChunk },
    { name: 'stored.bin', data: Buffer.alloc(100, 7), level: 0 },
  ]);
  assert.deepEqual(readZipEntries(rebuilt).map((entry) => entry.name), ['note.txt', 'c0.flashback', 'stored.bin']);

  const out = join(dir, 'rebuilt.zip');
  writeFileSync(out, rebuilt);
  const reopened = openArchive(out);
  assert.equal(reopened.readText('note.txt'), 'hello ✓');
  assert.deepEqual(reopened.read('c0.flashback'), source.read('c0.flashback'));
  assert.deepEqual(reopened.rawEntry('c0.flashback').data, sourceRawBytes);
  assert.equal(reopened.entry('stored.bin').method, 0);

  // Deflated entries: rebuilding from raw keeps method 8 and the exact bytes.
  const deflated = buildZip([{ name: 'a.txt', data: 'abc'.repeat(1000) }]);
  const deflatedPath = join(dir, 'deflated.zip');
  writeFileSync(deflatedPath, deflated);
  const first = openArchive(deflatedPath).rawEntry('a.txt');
  assert.equal(first.method, 8);
  const secondPath = join(dir, 'deflated-copy.zip');
  writeFileSync(secondPath, buildZip([{ name: 'a.txt', raw: first }]));
  const second = openArchive(secondPath).rawEntry('a.txt');
  assert.equal(second.method, 8);
  assert.deepEqual(second.data, first.data);
  assert.equal(openArchive(secondPath).readText('a.txt'), 'abc'.repeat(1000));
});

test('reader parses the synthetic Flashback replay', (t) => {
  const { path } = writeFixture(t);
  const analysis = analyzeReplay(path);
  assert.equal(analysis.kind, 'flashback');
  assert.equal(analysis.metadata.totalTicks, 18000);
  assert.equal(analysis.chunks.length, 3);
  for (const chunk of analysis.chunks) {
    assert.equal(chunk.ok, true);
    assert.equal(chunk.ticks, 6000);
  }
  const detail = inspectChunk(path, 'c0.flashback', { maxActions: 20 });
  assert.equal(detail.ticks, 6000);
  assert.equal(detail.actionCount, 6060); // 6000 next_tick + 60 game_packet
});

test('ReplayMod packet scan defaults to a full scan (past the old 200k cap)', (t) => {
  const dir = tempDir(t);
  const count = 200001;
  const frames = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i += 1) {
    frames.writeInt32BE(i, i * 8);
    frames.writeInt32BE(0, i * 8 + 4);
  }
  const path = join(dir, 'long.mcpr');
  writeFileSync(path, storedZip([
    { name: 'metaData.json', data: JSON.stringify({ duration: count - 1, mcversion: '1.21.1' }) },
    { name: 'recording.tmcpr', data: frames },
  ]));

  const full = analyzeReplay(path);
  assert.equal(full.kind, 'replaymod');
  assert.equal(full.packets.packetCount, count);
  assert.equal(full.packets.lastTimestamp, count - 1);
  assert.equal(full.packets.truncated, false);

  const capped = analyzeReplay(path, { maxPackets: 5 });
  assert.equal(capped.packets.packetCount, 5);
  assert.equal(capped.packets.truncated, true);
});

test('mc_replay_events decodes 26.3 system_chat NBT, filters action bars, and pages results', (t) => {
  const dir = tempDir(t);
  const systemChat = (text, actionBar = false) => Buffer.concat([
    Buffer.from([0x7c]), nbtTextComponent(text), Buffer.from([actionBar ? 1 : 0]),
  ]);
  const packets = {
    0: [systemChat('first message')],
    1: [systemChat('hidden action bar', true)],
    3: [systemChat('second message')],
    6: [systemChat('third message')],
  };
  const metadata = {
    protocol_version: 777,
    total_ticks: 8,
    chunks: { 'c0.flashback': { duration: 8, forcePlaySnapshot: false } },
  };
  const path = join(dir, 'chat.zip');
  writeFileSync(path, storedZip([
    { name: 'metadata.json', data: JSON.stringify(metadata) },
    { name: 'c0.flashback', data: flashbackChunkWithPackets(8, (i) => packets[i]) },
  ]));

  const all = extractChatEvents(path);
  assert.equal(all.total, 3);
  assert.deepEqual(all.events.map((event) => event.tick), [1, 4, 7]);
  assert.deepEqual(all.events.map((event) => event.text), ['first message', 'second message', 'third message']);
  assert.equal(all.events[0].chunk, 'c0.flashback');
  assert.equal(all.skippedActionBars, 1);
  assert.equal(all.malformedChatPackets, 0);
  assert.deepEqual(all.counts, { chat: 3, player_list_add: 0, player_list_remove: 0 });
  assert.equal(all.totalTicks, 8);

  const filtered = extractChatEvents(path, { fromTick: 4, toTick: 4 });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.events[0].text, 'second message');
  const paged = extractChatEvents(path, { offset: 1, limit: 1 });
  assert.equal(paged.events[0].text, 'second message');
  assert.equal(paged.truncated, true);
  assert.equal(extractChatEvents(path, { offset: 1, limit: 2 }).truncated, false);

  assert.equal(
    chatComponentText({ translate: 'chat.type.text', with: [{ text: 'Nero223333' }, { '': '有木头吗' }] }),
    '<Nero223333> 有木头吗',
  );
});

test('mc_replay_events decodes signed player_chat and player list add/remove', (t) => {
  const dir = tempDir(t);
  const uuid = '00112233-4455-6677-8899-aabbccddeeff';
  const uuidBytes = Buffer.from(uuid.replaceAll('-', ''), 'hex');
  const string = (value) => {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([varint(bytes.length), bytes]);
  };
  const timestamp = Buffer.alloc(8);
  timestamp.writeBigInt64BE(1700000000000n, 0);
  const playerInfo = Buffer.concat([
    varint(0x47), Buffer.from([1]), varint(1), uuidBytes, string('Alice'), varint(0),
  ]);
  const playerChat = Buffer.concat([
    varint(0x42), varint(1), uuidBytes, varint(1), Buffer.from([0]), string('hello world'), timestamp,
  ]);
  const playerRemove = Buffer.concat([varint(0x46), varint(1), uuidBytes]);
  const packets = { 0: [playerInfo], 1: [playerChat], 2: [playerRemove] };
  const metadata = {
    protocol_version: 777,
    total_ticks: 6,
    chunks: { 'c0.flashback': { duration: 6, forcePlaySnapshot: false } },
  };
  const path = join(dir, 'players.zip');
  writeFileSync(path, storedZip([
    { name: 'metadata.json', data: JSON.stringify(metadata) },
    { name: 'c0.flashback', data: flashbackChunkWithPackets(6, (i) => packets[i]) },
  ]));

  const result = extractEvents(path);
  assert.equal(result.total, 3);
  assert.deepEqual(result.events.map((event) => event.tick), [1, 2, 3]);
  assert.deepEqual(result.counts, { chat: 1, player_list_add: 1, player_list_remove: 1 });
  const [add, message, remove] = result.events;
  assert.equal(add.type, 'player_list_add');
  assert.equal(add.name, 'Alice');
  assert.equal(add.text, '+ Alice');
  assert.equal(message.type, 'chat');
  assert.equal(message.source, 'player_chat');
  assert.equal(message.senderUuid, uuid);
  assert.equal(message.senderName, 'Alice');
  assert.equal(message.plainMessage, 'hello world');
  assert.equal(message.text, '<Alice> hello world');
  assert.equal(message.timestamp, 1700000000000);
  assert.equal(remove.type, 'player_list_remove');
  assert.equal(remove.name, 'Alice');
  assert.equal(remove.text, '- Alice');
  assert.equal(result.malformedChatPackets, 0);
  assert.equal(result.malformedPlayerListPackets, 0);

  const chatsOnly = extractChatEvents(path);
  assert.equal(chatsOnly.total, 1);
  assert.equal(chatsOnly.events[0].source, 'player_chat');
});

test('trim writes a new archive, remaps markers, and leaves the source untouched', (t) => {
  const { dir, path: zipPath } = writeFixture(t);
  const before = readFileSync(zipPath);
  const source = openArchive(zipPath);
  const out = join(dir, 'trimmed.zip');

  const result = trimFlashback(zipPath, { fromTick: 100, toTick: 6000, output: out });
  assert.deepEqual(result.keptChunks, ['c0.flashback']);
  assert.deepEqual(result.actual, { fromTick: 0, toTick: 6000, totalTicks: 6000 });
  assert.equal(result.markersKept, 1);
  assert.equal(result.markersDropped, 2);
  assert.deepEqual(readFileSync(zipPath), before);

  const output = openArchive(out);
  const metadata = output.readJson('metadata.json');
  assert.equal(metadata.total_ticks, 6000);
  assert.deepEqual(Object.keys(metadata.chunks), ['c0.flashback']);
  // The requested fromTick=100 snaps down to chunk start 0, so marker 100 is
  // inside the kept 0..6000 range and keeps its tick.
  assert.equal(metadata.markers['100'].description, 'first');
  assert.equal(metadata.markers['6100'], undefined);
  assert.notEqual(metadata.uuid, source.readJson('metadata.json').uuid);
  assert.deepEqual(output.rawEntry('c0.flashback').data, source.rawEntry('c0.flashback').data);
  assert.ok(!output.names.includes('c1.flashback'));

  const reanalysis = analyzeReplay(out);
  assert.equal(reanalysis.metadata.totalTicks, 6000);
  assert.equal(reanalysis.chunks.length, 1);
  assert.equal(reanalysis.chunks[0].ticks, 6000);

  // A middle cut actually shifts markers: keep ticks 6100..12000 -> chunk c1
  // (6000..12000), so marker 6100 lands at tick 100 on the new timeline.
  const middleOut = join(dir, 'trimmed-middle.zip');
  const middle = trimFlashback(zipPath, { fromTick: 6100, toTick: 12000, output: middleOut });
  assert.deepEqual(middle.keptChunks, ['c1.flashback']);
  assert.deepEqual(middle.actual, { fromTick: 6000, toTick: 12000, totalTicks: 6000 });
  const middleMeta = openArchive(middleOut).readJson('metadata.json');
  assert.equal(middleMeta.markers['100'].description, 'second');
  assert.equal(middleMeta.markers['6100'], undefined);
  assert.deepEqual(readFileSync(zipPath), before);
});

test('trim default output for .flashback is a new file; output==source is refused', (t) => {
  const { dir, path: fbPath } = writeFixture(t, 'clip.flashback');
  const before = readFileSync(fbPath);

  const result = trimFlashback(fbPath, { fromTick: 0, toTick: 6000 });
  assert.equal(result.output, join(dir, 'clip.0-6000.trimmed.zip'));
  assert.notEqual(result.output, fbPath);
  assert.ok(existsSync(result.output));
  assert.deepEqual(readFileSync(fbPath), before);
  assert.equal(analyzeReplay(result.output).metadata.totalTicks, 6000);

  assert.throws(
    () => trimFlashback(fbPath, { fromTick: 0, toTick: 6000, output: fbPath }),
    /refusing to overwrite the source replay/,
  );
  assert.deepEqual(readFileSync(fbPath), before);
});

test('marker edits validate input, preserve raw chunks, and never overwrite old backups', (t) => {
  const { dir, path: zipPath } = writeFixture(t);
  const originalBytes = readFileSync(zipPath);
  const original = openArchive(zipPath);
  const originalChunkRaw = Buffer.from(original.rawEntry('c0.flashback').data);

  assert.throws(
    () => editMarkers(zipPath, { delete: [-1] }),
    /delete tick must be a non-negative integer/,
  );
  assert.throws(
    () => editMarkers(zipPath, { set: [{ tick: 1, description: 5 }] }),
    /description must be a string/,
  );
  assert.deepEqual(readFileSync(zipPath), originalBytes);

  const first = editMarkers(zipPath, {
    set: [{ tick: 200, description: 'review', colour: 255 }],
    delete: [100],
  });
  assert.equal(first.output, zipPath);
  assert.equal(first.backup, `${zipPath}.agent-backup`);
  assert.deepEqual(readFileSync(first.backup), originalBytes);

  let metadata = openArchive(zipPath).readJson('metadata.json');
  assert.equal(metadata.markers['100'], undefined);
  assert.equal(metadata.markers['200'].description, 'review');
  assert.equal(metadata.markers['200'].colour, 255);
  assert.equal(openArchive(zipPath).rawEntry('c0.flashback').data.equals(originalChunkRaw), true);

  const afterFirst = readFileSync(zipPath);
  const second = editMarkers(zipPath, { set: [{ tick: 300, description: 'second edit' }] });
  assert.equal(second.backup, `${zipPath}.agent-backup.1`);
  assert.deepEqual(readFileSync(second.backup), afterFirst);
  assert.deepEqual(readFileSync(`${zipPath}.agent-backup`), originalBytes);

  const out = join(dir, 'markers-out.zip');
  const separate = editMarkers(zipPath, {
    set: [{ tick: 400, description: 'separate copy' }],
    output: out,
  });
  assert.equal(separate.backup, null);
  assert.ok(existsSync(out));
  assert.equal(existsSync(`${zipPath}.agent-backup.2`), false);
  metadata = openArchive(out).readJson('metadata.json');
  assert.equal(metadata.markers['400'].description, 'separate copy');
});

test('splice keeps the chosen chunks verbatim, rebases markers, and guards the source', (t) => {
  const { dir, path: zipPath } = writeFixture(t);
  const before = readFileSync(zipPath);
  const source = openArchive(zipPath);
  const out = join(dir, 'spliced.zip');

  const result = spliceFlashback(zipPath, [
    { fromTick: 0, toTick: 6000 },
    { fromTick: 12000, toTick: 18000 },
  ], { output: out });
  assert.deepEqual(result.keptChunks, ['c0.flashback', 'c2.flashback']);
  assert.equal(result.actual.totalTicks, 12000);
  assert.equal(result.markersKept, 2);
  assert.equal(result.markersDropped, 1);

  const output = openArchive(out);
  const metadata = output.readJson('metadata.json');
  assert.equal(metadata.total_ticks, 12000);
  assert.deepEqual(Object.keys(metadata.chunks), ['c0.flashback', 'c2.flashback']);
  assert.equal(metadata.markers['100'].description, 'first');
  assert.equal(metadata.markers['6100'].description, 'third');
  assert.equal(metadata.markers['12100'], undefined);
  assert.ok(!output.names.includes('c1.flashback'));
  assert.deepEqual(output.rawEntry('c0.flashback').data, source.rawEntry('c0.flashback').data);
  assert.deepEqual(output.rawEntry('c2.flashback').data, source.rawEntry('c2.flashback').data);

  const reanalysis = analyzeReplay(out);
  assert.equal(reanalysis.metadata.totalTicks, 12000);
  assert.deepEqual(reanalysis.chunks.map((chunk) => chunk.name), ['c0.flashback', 'c2.flashback']);
  assert.equal(reanalysis.chunks.reduce((sum, chunk) => sum + chunk.ticks, 0), 12000);

  assert.deepEqual(readFileSync(zipPath), before);
  assert.throws(
    () => spliceFlashback(zipPath, [{ fromTick: 0, toTick: 6000 }], { output: zipPath }),
    /refusing to overwrite the source replay/,
  );
  assert.equal(outputPathFor('D:\\saves\\clip.flashback', '.spliced.zip'), 'D:\\saves\\clip.spliced.zip');
  assert.deepEqual(readFileSync(zipPath), before);
});

test('blocks scan finds the legacy single cache and reads every shard', (t) => {
  const dir = tempDir(t);
  // Size prefix + a 4-byte packet whose id (5) is not a level-chunk packet:
  // decodeChunkPacket throws and scanBlocks counts it as skipped.
  const invalidPacket = Buffer.concat([u32be(4), Buffer.from([5, 1, 2, 3])]);

  const legacy = join(dir, 'legacy.zip');
  writeFileSync(legacy, storedZip([
    { name: 'metadata.json', data: '{}' },
    { name: 'level_chunk_cache', data: invalidPacket },
  ]));
  const legacyResult = scanBlocks(legacy, { maxPackets: 8 });
  assert.equal(legacyResult.cacheEntry, 'level_chunk_cache');
  assert.deepEqual(legacyResult.cacheEntries, ['level_chunk_cache']);
  assert.equal(legacyResult.skipped, 1);
  assert.equal(legacyResult.decoded, 0);

  // Shards listed out of order must be followed in numeric order and all read.
  const sharded = join(dir, 'sharded.zip');
  writeFileSync(sharded, storedZip([
    { name: 'metadata.json', data: '{}' },
    { name: 'level_chunk_caches/1', data: invalidPacket },
    { name: 'level_chunk_caches/0', data: invalidPacket },
  ]));
  const shardedResult = scanBlocks(sharded, { maxPackets: 8 });
  assert.deepEqual(shardedResult.cacheEntries, ['level_chunk_caches/0', 'level_chunk_caches/1']);
  assert.equal(shardedResult.skipped, 2);
  assert.equal(shardedResult.cacheBytes, invalidPacket.length * 2);

  const none = join(dir, 'none.zip');
  writeFileSync(none, storedZip([{ name: 'metadata.json', data: '{}' }]));
  assert.throws(() => scanBlocks(none), /no level_chunk_cache/);

  const old = join(dir, 'old.zip');
  writeFileSync(old, storedZip([
    { name: 'metadata.json', data: JSON.stringify({ protocol_version: 774 }) },
    { name: 'level_chunk_cache', data: invalidPacket },
  ]));
  assert.throws(() => scanBlocks(old), /supports MC 26\.1\+.*protocol 774/);
});

test('blocks decoder reads the 26.x chunkData section format (single, indirect, direct)', () => {
  const table = loadBlockTable();
  assert.match(table.source, /26\.3/);
  assert.equal(table.packetId, 46);
  assert.equal(loadBlockTable(undefined, 776).packetId, 45);
  assert.equal(loadBlockTable(undefined, 775).packetId, 45);
  assert.equal(stateToName(loadBlockTable(undefined, 777), 33774), 'deepslate');
  assert.equal(stateToName(loadBlockTable(undefined, 776), 1), 'stone');
  const stoneName = stateToName(table, 1);
  const palette18 = Array.from({ length: 18 }, (_, i) => i);
  const packet = chunkPacket({
    x: 5,
    z: -7,
    sections: [
      // bits=0: one state id fills the whole section; biomes use their own container
      { blockCount: 4096, blockBits: 0, blocks: { single: 1 } },
      // bits=5: 18-entry palette (storage bits 5, 12 entries per long, 342 longs)
      {
        blockCount: 4096,
        blockBits: 5,
        blocks: { palette: palette18, values: Array.from({ length: 4096 }, (_, i) => i % 18) },
      },
      // bits=15 > maxIndirect(8): direct global state ids, 4 entries per long
      {
        blockCount: 4096,
        blockBits: 15,
        blocks: { values: new Array(4096).fill(1) },
      },
    ],
  });

  const decoded = decodeChunkPacket(packet, table);
  assert.equal(decoded.x, 5);
  assert.equal(decoded.z, -7);
  assert.equal(decoded.undecodable, 0);
  assert.equal(decoded.sections.length, 3);

  assert.equal(decoded.sections[0].bits, 0);
  assert.equal(decoded.sections[0].histogram[stoneName], 4096);
  assert.equal(decoded.sections[1].bits, 5);
  assert.equal(decoded.sections[1].histogram.invalid_index, undefined);
  assert.equal(Object.values(decoded.sections[1].histogram).reduce((a, b) => a + b, 0), 4096);
  assert.equal(decoded.sections[2].bits, 15);
  assert.equal(decoded.sections[2].histogram[stoneName], 4096);
  // Only 3 sections here, so the unknown min_y must not be guessed.
  assert.equal(decoded.sections[0].yBase, null);
});

test('editor-state honours per-item scene, verifies writes, and keeps numbered backups', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'state.json');
  const initial = {
    sceneIndex: 0,
    usedByPaths: [],
    scenes: [
      { name: 'A', exportStartTicks: 0, exportEndTicks: 100, keyframeTracks: [] },
      { name: 'B', exportStartTicks: 0, exportEndTicks: 100, keyframeTracks: [] },
    ],
  };
  writeFileSync(file, `${JSON.stringify(initial, null, 2)}\n`);
  const initialBytes = readFileSync(file);

  const first = writeKeyframes(file, {
    force: true,
    set: [{
      scene: 1,
      tick: 10,
      keyframe: { type: 'camera', position: [1, 2, 3], yaw: 0, pitch: 0, roll: 0 },
    }],
  });
  assert.equal(first.applied.set[0].scene, 1);
  assert.equal(first.backup, `${file}.agent-backup`);
  assert.deepEqual(readFileSync(first.backup), initialBytes);

  let state = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(state.scenes[0].keyframeTracks.length, 0);
  const cameraTrack = state.scenes[1].keyframeTracks.find((track) => track.keyframeType === 'CAMERA');
  assert.ok(cameraTrack);
  assert.equal(cameraTrack.keyframesByTick['10'].type, 'camera');

  const afterFirst = readFileSync(file);
  const second = writeKeyframes(file, {
    force: true,
    set: [{ tick: 5, keyframe: { type: 'freeze', freeze: true } }],
    delete: [{ scene: 1, tick: 10, type: 'camera' }],
  });
  assert.equal(second.backup, `${file}.agent-backup.1`);
  assert.deepEqual(readFileSync(second.backup), afterFirst);
  assert.deepEqual(readFileSync(`${file}.agent-backup`), initialBytes);
  assert.equal(second.applied.delete[0].scene, 1);

  state = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(
    state.scenes[0].keyframeTracks.find((track) => track.keyframeType === 'FREEZE').keyframesByTick['5'].type,
    'freeze',
  );
  assert.equal(
    state.scenes[1].keyframeTracks.find((track) => track.keyframeType === 'CAMERA').keyframesByTick['10'],
    undefined,
  );

  assert.throws(
    () => writeKeyframes(file, {
      force: true,
      set: [{ scene: 9, tick: 1, keyframe: { type: 'freeze', freeze: true } }],
    }),
    /scene index 9 out of range/,
  );
});

test('video export planner reads Flashback config and writes the export range safely', (t) => {
  const dir = tempDir(t);
  const stateDir = join(dir, 'flashback', 'editor_states');
  const configDir = join(dir, 'config', 'flashback');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const file = join(stateDir, 'state.json');
  const camera = (position) => ({
    type: 'camera', position, yaw: 0, pitch: 0, roll: 0, interpolation_type: 'SMOOTH',
  });
  writeFileSync(file, JSON.stringify({
    sceneIndex: 0,
    usedByPaths: [],
    scenes: [{
      name: 'Export scene',
      exportStartTicks: -1,
      exportEndTicks: -1,
      keyframeTracks: [{
        keyframeType: 'CAMERA',
        enabled: true,
        keyframesByTick: { 100: camera([1, 2, 3]), 500: camera([4, 5, 6]) },
      }],
    }],
  }));
  writeFileSync(join(configDir, 'flashback.json'), JSON.stringify({
    internalExport: {
      resolution: [1280, 720],
      framerate: [30],
      container: 'MP4',
      videoCodec: 'H264',
      audioCodec: 'MP3',
      recordAudio: false,
      noGui: true,
      ssaa: false,
      defaultExportPath: dir,
    },
    exporting: { defaultExportFilename: '%date%T%time%', exportRenderDummyFrames: 0, useSystemFFmpeg: false },
  }));

  assert.throws(() => planVideoExport(file), /export range is not set/);
  const preview = planVideoExport(file, { fromTick: 100, toTick: 500 });
  assert.equal(preview.ticks, 400);
  assert.equal(preview.durationSeconds, 20);
  assert.equal(preview.framerate, 30);
  assert.equal(preview.estimatedFrames, 600);
  assert.deepEqual(preview.resolution, [1280, 720]);
  assert.equal(preview.cameraKeyframes, 2);
  assert.equal(preview.cameraKeyframesInRange, 2);
  assert.equal(preview.configFound, true);
  assert.equal(preview.recordAudio, false);
  assert.equal(preview.rangeIsPersisted, false);
  assert.ok(preview.suggestedOutput.endsWith('-t100-500.mp4'));

  assert.throws(() => writeExportRange(file, { fromTick: 100, toTick: 500 }), /modified .*s ago/);
  const wrote = writeExportRange(file, { fromTick: 100, toTick: 500, force: true });
  assert.equal(wrote.exportStartTicks, 100);
  assert.equal(wrote.exportEndTicks, 500);
  assert.equal(wrote.previous.exportStartTicks, -1);
  assert.ok(existsSync(wrote.backup));

  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.scenes[0].exportStartTicks, 100);
  assert.equal(saved.scenes[0].exportEndTicks, 500);
  assert.equal(saved.scenes[0].keyframeTracks[0].keyframesByTick['100'].type, 'camera');
  assert.equal(saved.scenes[0].keyframeTracks[0].keyframesByTick['500'].position[2], 6);

  const persisted = planVideoExport(file);
  assert.equal(persisted.rangeIsPersisted, true);
  assert.equal(persisted.fromTick, 100);
  assert.equal(persisted.toTick, 500);
  assert.throws(() => writeExportRange(file, { fromTick: 500, toTick: 100, force: true }), /empty export range/);
});

test('FlashbackMCP bridge client authenticates and surfaces bridge errors', async (t) => {
  const dir = tempDir(t);
  const token = 'a'.repeat(64);
  let seenAuth = null;
  let seenBody = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seenAuth = req.headers.authorization;
      seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      if (seenBody.tool === 'fail') res.end(JSON.stringify({ ok: false, error: 'boom' }));
      else res.end(JSON.stringify({ ok: true, result: { state: 'menu', echo: seenBody.args } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const bridgeFile = join(dir, 'bridge.json');
  writeFileSync(bridgeFile, JSON.stringify({ port, token }));

  const result = await callFlashback('status', { x: 1 }, { bridgeFile });
  assert.equal(seenAuth, `Bearer ${token}`);
  assert.deepEqual(seenBody, { tool: 'status', args: { x: 1 } });
  assert.deepEqual(result, { state: 'menu', echo: { x: 1 } });
  await assert.rejects(() => callFlashback('fail', {}, { bridgeFile }), /boom/);
  await assert.rejects(() => callFlashback('status', {}, { bridgeFile: join(dir, 'missing.json') }), /not available/i);
});
