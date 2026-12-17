#!/usr/bin/env node
/**
 * Real-replay acceptance harness (Phase 1 of the project plan).
 *
 * Usage:
 *   node scripts/acceptance.mjs <replay> [<replay> ...] [--keep] [--report <json>]
 *
 * For each archive it runs the read-only and edit pipelines against TEMP
 * outputs; real recordings are never modified. It asserts the invariants the
 * README promises (tick sums, source hashes, output re-parse) and exits
 * non-zero on the first failed check. `--keep` leaves the generated outputs in
 * the printed temp directory for inspection.
 */

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { analyzeReplay, inspectChunk } from '../lib/replay.js';
import { trimFlashback } from '../lib/trim.js';
import { editMarkers } from '../lib/markers.js';
import { spliceFlashback } from '../lib/splice.js';
import { scanBlocks } from '../lib/blocks.js';
import { readEditorState, writeKeyframes } from '../lib/editor-state.js';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function ticksOf(analysis) {
  return analysis.chunks.reduce((sum, chunk) => sum + (chunk.ticks ?? 0), 0);
}

async function acceptance(path, index, workDir, report) {
  const name = basename(path);
  report.name = name;
  report.path = path;
  report.bytes = statSync(path).size;
  report.sha256 = await sha256(path);

  const started = Date.now();
  const analysis = analyzeReplay(path);
  report.kind = analysis.kind;
  report.analyzeMs = Date.now() - started;

  if (analysis.kind === 'replaymod') {
    check(analysis.packets, 'ReplayMod scan returned no packet framing');
    check(!analysis.packets.truncated, 'ReplayMod packet scan was truncated by default');
    check(analysis.packets.packetCount > 0, 'ReplayMod recording has no packets');
    report.mcversion = analysis.metadata.mcversion;
    report.durationMs = analysis.metadata.durationMs;
    report.packets = {
      count: analysis.packets.packetCount,
      firstTimestamp: analysis.packets.firstTimestamp,
      lastTimestamp: analysis.packets.lastTimestamp,
      averagePayload: analysis.packets.averagePayload,
      truncated: analysis.packets.truncated,
    };
    check(analysis.packets.lastTimestamp <= analysis.metadata.durationMs + 1000,
      `last packet timestamp ${analysis.packets.lastTimestamp} exceeds duration ${analysis.metadata.durationMs}`);
    report.sourceUnchanged = (await sha256(path)) === report.sha256;
    check(report.sourceUnchanged, 'source archive changed during read-only validation');
    return report;
  }

  check(analysis.kind === 'flashback', `unrecognized archive kind: ${analysis.kind}`);
  report.version = analysis.metadata.versionString;
  report.protocol = analysis.metadata.protocolVersion;
  report.totalTicks = analysis.metadata.totalTicks;
  report.chunks = analysis.chunks.length;
  report.markers = Object.keys(analysis.metadata.markers ?? {}).length;

  const badChunks = analysis.chunks.filter((chunk) => !chunk.ok);
  check(badChunks.length === 0, `chunk parse failures: ${badChunks.map((c) => c.name).join(', ')}`);
  const tickSum = ticksOf(analysis);
  report.ticksSum = tickSum;
  check(tickSum === analysis.metadata.totalTicks,
    `Σ chunk ticks ${tickSum} !== metadata.total_ticks ${analysis.metadata.totalTicks}`);

  // Deep-dive one chunk (the documented "drill" step).
  const firstChunk = analysis.chunks[0];
  const detail = inspectChunk(path, firstChunk.name, { maxActions: 10, maxTicks: 3 });
  check(detail.ticks === firstChunk.ticks, 'inspectChunk tick count differs from analysis');
  report.firstChunk = { name: detail.chunk, actions: detail.actionCount, ticks: detail.ticks, snapshotSize: detail.snapshotSize };

  // ── trim: keep the first chunk exactly, write a NEW archive ─────────────
  const firstTicks = firstChunk.ticks;
  const trimOut = join(workDir, `${index}-trim.zip`);
  const trimStarted = Date.now();
  const trim = trimFlashback(path, { fromTick: 0, toTick: firstTicks, output: trimOut });
  const trimAnalysis = analyzeReplay(trimOut);
  check(trimAnalysis.metadata.totalTicks === trim.actual.totalTicks,
    `trim total_ticks ${trimAnalysis.metadata.totalTicks} !== plan ${trim.actual.totalTicks}`);
  check(trimAnalysis.chunks.length === trim.keptChunks.length, 'trim chunk count differs from plan');
  check(ticksOf(trimAnalysis) === trim.actual.totalTicks, 'trim output ticks do not add up');
  check(trim.keptChunks.length === 1 && trim.keptChunks[0] === firstChunk.name,
    `first-chunk trim kept unexpected chunks: ${trim.keptChunks.join(', ')}`);
  report.trim = {
    keptChunks: trim.keptChunks.length,
    totalTicks: trim.actual.totalTicks,
    outputBytes: trim.outputBytes,
    ms: Date.now() - trimStarted,
    reparseOk: true,
  };

  // ── marker: write a separate archive and read the marker back ────────────
  const markerTick = Math.min(100, Math.max(0, analysis.metadata.totalTicks - 1));
  const markerOut = join(workDir, `${index}-marker.zip`);
  const markerStarted = Date.now();
  editMarkers(path, {
    set: [{ tick: markerTick, description: 'acceptance marker' }],
    output: markerOut,
  });
  const markerAnalysis = analyzeReplay(markerOut);
  check(markerAnalysis.metadata.markers?.[String(markerTick)]?.description === 'acceptance marker',
    'marker round-trip failed');
  check(markerAnalysis.metadata.totalTicks === analysis.metadata.totalTicks, 'marker edit changed total_ticks');
  report.marker = { tick: markerTick, markersAfter: Object.keys(markerAnalysis.metadata.markers).length, ms: Date.now() - markerStarted };

  // ── splice: drop the middle (keep first + last when there are 3+ chunks) ─
  let segments;
  if (analysis.chunks.length === 1) {
    segments = [{ fromTick: 0, toTick: analysis.metadata.totalTicks }];
  } else if (analysis.chunks.length === 2) {
    segments = [{ fromTick: 0, toTick: firstTicks }];
  } else {
    const last = analysis.chunks[analysis.chunks.length - 1];
    segments = [
      { fromTick: 0, toTick: firstTicks },
      { fromTick: analysis.metadata.totalTicks - last.ticks, toTick: analysis.metadata.totalTicks },
    ];
  }
  const spliceOut = join(workDir, `${index}-splice.zip`);
  const spliceStarted = Date.now();
  const splice = spliceFlashback(path, segments, { output: spliceOut });
  const spliceAnalysis = analyzeReplay(spliceOut);
  check(spliceAnalysis.metadata.totalTicks === splice.actual.totalTicks,
    `splice total_ticks ${spliceAnalysis.metadata.totalTicks} !== plan ${splice.actual.totalTicks}`);
  check(ticksOf(spliceAnalysis) === splice.actual.totalTicks, 'splice output ticks do not add up');
  check(spliceAnalysis.chunks.length === splice.keptChunks.length, 'splice chunk count differs from plan');
  report.splice = {
    segments: segments.length,
    keptChunks: splice.keptChunks.length,
    totalTicks: splice.actual.totalTicks,
    ms: Date.now() - spliceStarted,
    reparseOk: true,
  };

  // ── blocks: decode two real cached chunk packets (26.1+ only) ────────────
  if (analysis.hasBlockCache) {
    if (Number.isInteger(analysis.metadata.protocolVersion) && analysis.metadata.protocolVersion < 775) {
      report.blocks = { skipped: `protocol ${analysis.metadata.protocolVersion} is not supported by the block decoder` };
    } else {
      const blocksStarted = Date.now();
      const blocks = scanBlocks(path, { maxPackets: 2 });
      check(blocks.decoded > 0, `block scan decoded ${blocks.decoded} packets, skipped ${blocks.skipped}`);
      check(blocks.decoded === 2, `expected 2 decoded block packets, got ${blocks.decoded}`);
      report.blocks = {
        decoded: blocks.decoded,
        skipped: blocks.skipped,
        table: blocks.blockTable,
        cacheBytes: blocks.cacheBytes,
        ms: Date.now() - blocksStarted,
        topBlocks: blocks.chunks[0]?.topBlocks?.slice(0, 5),
      };
    }
  } else {
    report.blocks = { skipped: 'no block cache in replay' };
  }

  // ── camera: read the real editor state matching this replay; write on a copy ─
  const flashbackDir = dirname(dirname(path));
  const editorStatePath = join(flashbackDir, 'editor_states', `${analysis.metadata.uuid}.json`);
  if (existsSync(editorStatePath)) {
    const state = readEditorState(editorStatePath);
    const tracks = state.scenes.flatMap((scene) => scene.keyframeTracks ?? []);
    const keyframeCount = tracks.reduce((sum, track) => sum + Object.keys(track.keyframesByTick ?? {}).length, 0);
    const copy = join(workDir, `${index}-editor-state.json`);
    copyFileSync(editorStatePath, copy);
    const written = writeKeyframes(copy, {
      force: true,
      set: [{ tick: 0, keyframe: { type: 'freeze', freeze: true } }],
    });
    const reread = readEditorState(copy);
    const freeze = reread.scenes[0].keyframeTracks.find((track) => track.keyframeType === 'FREEZE');
    check(freeze?.keyframesByTick?.['0']?.type === 'freeze', 'editor-state write verification failed');
    check(written.backup && existsSync(written.backup), 'editor-state backup missing');
    report.camera = {
      scenes: state.scenes.length,
      tracks: tracks.length,
      keyframes: keyframeCount,
      usedByPaths: state.usedByPaths ?? [],
      usedByPathsMatches: (state.usedByPaths ?? []).some((p) => p.toLowerCase() === path.toLowerCase()),
      writeVerifiedOnCopy: true,
    };
  } else {
    report.camera = { skipped: 'no matching editor state file' };
  }

  report.sourceUnchanged = (await sha256(path)) === report.sha256;
  check(report.sourceUnchanged, 'source archive changed during acceptance run');
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  let keep = false;
  let reportPath = null;
  const paths = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--keep') keep = true;
    else if (args[i] === '--report') reportPath = args[++i];
    else paths.push(args[i]);
  }
  if (paths.length === 0) {
    console.error('usage: node scripts/acceptance.mjs <replay> [<replay> ...] [--keep] [--report <json>]');
    process.exit(2);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'mc-replay-accept-'));
  const report = { startedAt: new Date().toISOString(), workDir: keep ? workDir : null, archives: [], failures: [] };
  let failed = false;
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i];
    const entry = {};
    report.archives.push(entry);
    try {
      await acceptance(path, i, workDir, entry);
      console.log(`PASS ${entry.kind} ${entry.name} ` + JSON.stringify({
        version: entry.version ?? entry.mcversion,
        chunks: entry.chunks,
        ticks: entry.totalTicks ?? entry.durationMs,
        trim: entry.trim?.totalTicks,
        marker: entry.marker?.tick,
        splice: entry.splice?.totalTicks,
        blocks: entry.blocks?.decoded,
        camera: entry.camera?.writeVerifiedOnCopy,
      }));
    } catch (error) {
      failed = true;
      entry.error = error.message;
      report.failures.push({ name: entry.name, path, error: error.message });
      console.error(`FAIL ${basename(path)}: ${error.message}`);
    }
  }
  report.finishedAt = new Date().toISOString();
  if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (keep) console.log(`outputs kept in ${workDir}`);
  else rmSync(workDir, { recursive: true, force: true });
  console.log(`\n${report.archives.length - report.failures.length}/${report.archives.length} archives passed acceptance`);
  process.exit(failed ? 1 : 0);
}

await main();
