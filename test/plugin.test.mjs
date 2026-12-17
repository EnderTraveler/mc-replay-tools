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
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { crc32, buildZip, readZipEntries, openArchive } from '../lib/zip.js';
import { analyzeReplay, inspectChunk } from '../lib/replay.js';
import { trimFlashback } from '../lib/trim.js';
import { editMarkers } from '../lib/markers.js';
import { spliceFlashback } from '../lib/splice.js';
import { scanBlocks } from '../lib/blocks.js';
import { writeKeyframes } from '../lib/editor-state.js';
import { outputPathFor } from '../lib/output.js';

// ── synthetic Flashback fixture ────────────────────────────────────────────

function u32be(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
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

// ── tests ──────────────────────────────────────────────────────────────────

test('plugin entry imports cleanly (zip writer exports are present)', async () => {
  const mod = await import('../index.js');
  assert.equal(mod.name, 'mc-replay-tools');
  assert.equal(typeof mod.apply, 'function');
  assert.ok(mod.inject.includes('tools'));
  assert.equal(typeof buildZip, 'function');
});

test('apply registers all eight tools and the tool wrappers work end to end', async (t) => {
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
    'mc_replay_blocks', 'mc_replay_camera', 'mc_replay_chunk', 'mc_replay_find',
    'mc_replay_inspect', 'mc_replay_marker', 'mc_replay_splice', 'mc_replay_trim',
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
