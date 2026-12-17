/**
 * Host half of MC Replay Tools.
 *
 * Provides:
 *   - agent tools for locating and inspecting replay files
 *   - a small REST surface the Web panel reads
 */

import { existsSync, statSync, readdirSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { analyzeReplay, inspectChunk, REPLAY_KIND } from './lib/replay.js';
import { planFlashbackTrim, trimFlashback } from './lib/trim.js';
import { editMarkers } from './lib/markers.js';
import { planFlashbackSplice, spliceFlashback } from './lib/splice.js';
import { readEditorState, writeKeyframes, writeExportRange } from './lib/editor-state.js';
import { scanBlocks } from './lib/blocks.js';
import { registerReplaySkill } from './lib/skill.js';
import { extractEvents } from './lib/events.js';
import { planVideoExport } from './lib/export.js';

export const name = 'mc-replay-tools';
export const inject = ['tools', 'webServer', 'skills'];

/** Extensions treated as replay archives. */
const REPLAY_EXTENSIONS = new Set(['.zip', '.flashback', '.mcpr']);

/** Cache of analyzed replays, keyed by path + mtime + size + scan depth. */
const analysisCache = new Map();
const CACHE_LIMIT = 8;

function cacheKey(path, options) {
  const stat = statSync(path);
  const scanChunks = options.scanChunks !== false ? 'full' : 'fast';
  return `${path}::${stat.mtimeMs}::${stat.size}::${scanChunks}`;
}

/** Analyze a replay, reusing a cached result when the file is unchanged. */
export function analyzeCached(path, options = {}) {
  const key = cacheKey(path, options);
  const cached = analysisCache.get(key);
  if (cached) return cached;
  const result = analyzeReplay(path, options);
  if (analysisCache.size >= CACHE_LIMIT) {
    analysisCache.delete(analysisCache.keys().next().value);
  }
  analysisCache.set(key, result);
  return result;
}

/** Candidate roots that commonly hold replays. */
export function defaultReplayRoots() {
  const roots = [];
  const push = (value) => {
    if (value && existsSync(value) && !roots.includes(value)) roots.push(value);
  };
  push(process.env.MC_REPLAY_DIR);

  // Replays live either beside the launcher's .minecraft or, when each instance
  // keeps its own game directory, under versions/<name>/.
  const gameDirs = [
    join(homedir(), 'AppData', 'Roaming', '.minecraft'),
    ...['D:', 'C:', 'E:', 'F:'].map((drive) => join(drive, 'mc', '.minecraft')),
    ...['D:', 'C:', 'E:', 'F:'].map((drive) => join(drive, '.minecraft')),
  ];
  for (const gameDir of gameDirs) {
    push(join(gameDir, 'flashback', 'replays'));
    push(join(gameDir, 'replay_recordings'));
    const versionsDir = join(gameDir, 'versions');
    if (!existsSync(versionsDir)) continue;
    let versions = [];
    try {
      versions = readdirSync(versionsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const version of versions) {
      push(join(versionsDir, version, 'flashback', 'replays'));
      push(join(versionsDir, version, 'replay_recordings'));
    }
  }
  return roots;
}

/** Find replay archives under the given roots. */
export function findReplays(options = {}) {
  const { roots = defaultReplayRoots(), maxDepth = 5, limit = 50, query = '' } = options;
  // Walk EVERYTHING first, sort by recency, then apply the limit.
  // Trimming during the walk would silently favor directories that happen to
  // come first in the roots list — the newest file in a later root would
  // vanish from the results (real bug: the 141.7 MB newest replay was
  // missing at limit 20/40/60 because 1.21.11 roots fill the quota first).
  const found = [];
  const needle = query.trim().toLowerCase();

  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!REPLAY_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      if (needle && !full.toLowerCase().includes(needle)) continue;
      try {
        const stat = statSync(full);
        found.push({
          path: full,
          name: entry.name,
          sizeBytes: stat.size,
          modified: new Date(stat.mtimeMs).toISOString(),
        });
      } catch {
        /* unreadable entry: skip */
      }
    }
  };

  for (const root of roots) walk(root, 0);
  found.sort((a, b) => b.modified.localeCompare(a.modified));
  return { roots, found: found.slice(0, limit), truncated: found.length > limit };
}

/** Render a compact text report the agent can read directly. */
export function formatSummary(analysis) {
  const lines = [];
  const meta = analysis.metadata ?? {};

  if (analysis.kind === REPLAY_KIND.FLASHBACK) {
    lines.push(`Flashback replay: ${analysis.fileName}`);
    lines.push(`  name        ${meta.name ?? '?'}`);
    lines.push(`  world       ${meta.worldName ?? '?'}`);
    lines.push(`  version     MC ${meta.versionString ?? '?'} (data ${meta.dataVersion ?? '?'}, protocol ${meta.protocolVersion ?? '?'})`);
    lines.push(`  duration    ${meta.totalTicks} ticks = ${meta.durationSeconds.toFixed(1)}s (${(meta.durationSeconds / 60).toFixed(1)} min)`);
    lines.push(`  mods        ${meta.modCount}`);
    lines.push(`  icon        ${analysis.hasIcon ? 'yes' : 'no'}   block cache ${analysis.hasBlockCache ? 'yes' : 'no'}`);
    const markerTicks = Object.keys(meta.markers ?? {});
    lines.push(`  markers     ${markerTicks.length}`);
    for (const tick of markerTicks.slice(0, 10)) {
      const marker = meta.markers[tick];
      const label = marker?.name ?? marker?.label ?? JSON.stringify(marker);
      lines.push(`    @${tick} (${(Number(tick) / 20).toFixed(2)}s) ${label}`);
    }
    lines.push(`  chunks      ${analysis.chunks.length}`);
    for (const chunk of analysis.chunks) {
      if (chunk.ok === false) {
        lines.push(`    ${chunk.name}  FAILED: ${chunk.error}`);
        continue;
      }
      if (chunk.ok !== true) {
        // scanChunks:false gives metadata-only chunk entries (no ticks/histogram yet).
        lines.push(`    ${chunk.name}  ${chunk.size}B compressed ${chunk.compressedSize}B (scan skipped)`);
        continue;
      }
      const top = Object.entries(chunk.histogram).slice(0, 4)
        .map(([k, v]) => `${k}=${v}`).join(' ');
      lines.push(
        `    ${chunk.name}  ticks=${chunk.ticks} actions=${chunk.actionCount} snapshot=${chunk.snapshotSize}B  [${top}]`,
      );
    }
    return lines.join('\n');
  }

  if (analysis.kind === REPLAY_KIND.REPLAYMOD) {
    lines.push(`ReplayMod replay: ${analysis.fileName}`);
    lines.push(`  server      ${meta.serverName ?? (meta.singleplayer ? 'singleplayer' : '?')}`);
    lines.push(`  version     MC ${meta.mcversion ?? '?'} (protocol ${meta.protocol ?? '?'})`);
    lines.push(`  duration    ${meta.durationMs} ms (${meta.durationSeconds.toFixed(1)}s)`);
    lines.push(`  format      ${meta.fileFormat ?? '?'} v${meta.fileFormatVersion ?? '?'}`);
    lines.push(`  players     ${(meta.players ?? []).length}   markers ${(meta.markers ?? []).length}`);
    if (analysis.packets) {
      const p = analysis.packets;
      lines.push(
        `  packets     ${p.packetCount} (avg payload ${p.averagePayload}B, t=${p.firstTimestamp}..${p.lastTimestamp})`
        + (p.truncated ? '  [TRUNCATED — increase maxPackets for a full scan]' : ''),
      );
    }
    return lines.join('\n');
  }

  lines.push(`Unrecognized archive: ${analysis.fileName}`);
  lines.push(`  ${analysis.error ?? 'unknown error'}`);
  return lines.join('\n');
}

const textOutput = (fn) => ({
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: fn(value) }],
});

/** Render a trim plan or result as readable text. */
function formatTrimPlan(plan) {
  const lines = [
    `Trim plan: ${plan.sourceName}`,
    `  requested    tick ${plan.requested.fromTick}..${plan.requested.toTick}`,
    `  actual       tick ${plan.actual.fromTick}..${plan.actual.toTick} (${plan.actual.totalTicks} ticks = ${(plan.durationSeconds / 60).toFixed(1)} min)`,
  ];
  if (plan.snapped) {
    lines.push(`  snapped      YES — cuts aligned to chunk boundaries (chunk snapshots required)`);
  }
  lines.push(
    `  dropped      head ${plan.droppedHead} ticks, tail ${plan.droppedTail} ticks (${(plan.droppedSeconds / 60).toFixed(1)} min total)`,
    `  chunks kept  ${plan.keptChunks.length} (${plan.keptChunks[0]} .. ${plan.keptChunks[plan.keptChunks.length - 1]})`,
    `  chunks cut   ${plan.droppedChunks.length}`,
    `  markers      ${plan.markersKept} kept, ${plan.markersDropped} outside range`,
  );
  if (plan.estimatedBytes) {
    lines.push(`  estimated    ${(plan.estimatedBytes / 1024 / 1024).toFixed(1)} MB of chunk data`);
  }
  return lines.join('\n');
}

/** Render a splice plan or result as readable text. */
function formatSplicePlan(plan) {
  const lines = [
    `Splice plan: ${plan.sourceName}`,
    `  segments     ${plan.segments.map((s) => `${(s.from / 20).toFixed(1)}s-${(s.to / 20).toFixed(1)}s`).join(', ')}`,
    `  new duration ${plan.actual.totalTicks} ticks = ${(plan.durationSeconds / 60).toFixed(1)} min (was ${plan.originalTotalTicks})`,
    `  chunks kept  ${plan.keptChunks.length}`,
    `  chunks cut   ${plan.droppedChunks.length}`,
    `  markers      ${plan.markersKept} kept (rebased), ${plan.markersDropped} outside segments`,
  ];
  if (plan.pieces?.length) {
    lines.push(`  pieces       ${plan.pieces.map((p) => `${p.chunk.replace('.flashback', '')}@${p.oldStart}->${p.newStart}`).join(', ')}`);
  }
  return lines.join('\n');
}

export function apply(ctx) {
  // ── Embedded skill: the agent-side operating manual ────────────────────
  // Optional: stays inactive in profiles without the skills service.
  ctx.effect(() => registerReplaySkill(ctx), 'mc-replay-tools.skill');

  // ── Agent tools ────────────────────────────────────────────────────────
  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_find',
    description:
      'Find Minecraft replay files (Flashback .zip/.flashback, ReplayMod .mcpr) on this machine. '
      + 'Searches common launcher replay directories by default, newest first.',
    parameters: {
      roots: {
        type: 'string',
        description:
          'Extra directories to search, separated by semicolons. Omit to use the common Minecraft replay locations.',
      },
      query: { type: 'string', description: 'Only keep paths containing this substring.' },
      limit: { type: 'number', description: 'Maximum results, default 20.' },
      maxDepth: { type: 'number', description: 'Directory recursion depth, default 5.' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const extraRoots = typeof args.roots === 'string'
        ? args.roots.split(';').map((item) => item.trim()).filter(Boolean)
        : [];
      const result = findReplays({
        roots: extraRoots.length > 0 ? extraRoots : undefined,
        query: typeof args.query === 'string' ? args.query : '',
        limit: Number.isFinite(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 20,
        maxDepth: Number.isFinite(args.maxDepth) ? Math.max(1, Math.min(12, args.maxDepth)) : 5,
      });
      if (result.found.length === 0) {
        return {
          count: 0,
          roots: result.roots,
          message: `No replay files found.\nSearched: ${result.roots.join(', ') || '(no known roots exist)'}`,
        };
      }
      const lines = result.found.map(
        (item) => `${(item.sizeBytes / 1024 / 1024).toFixed(1)}MB  ${item.modified}  ${item.path}`,
      );
      return {
        count: result.found.length,
        roots: result.roots,
        files: result.found,
        message: `${result.found.length} replay file(s):\n${lines.join('\n')}`,
      };
    },
  }), 'mc-replay-tools.find');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_inspect',
    description:
      'Inspect one Minecraft replay file: container entries, metadata, and (for Flashback) per-chunk '
      + 'tick counts, snapshot size, and action histograms. Use this before editing anything.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the replay archive.' },
      scanChunks: {
        type: 'boolean',
        description: 'Parse every chunk of a Flashback replay (default true). Set false for a fast container-only read.',
      },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      try {
        const analysis = analyzeCached(path, { scanChunks: args.scanChunks !== false });
        return { ok: true, analysis, message: formatSummary(analysis) };
      } catch (error) {
        return { ok: false, message: `Failed to inspect ${path}: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.inspect');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_chunk',
    description:
      'Dump one Flashback chunk: action name table, snapshot size, per-tick action grouping, and byte offsets. '
      + 'Use this to find where a tick range starts before trimming.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      chunk: { type: 'string', required: true, description: 'Chunk entry name, e.g. c0.flashback.' },
      maxActions: { type: 'number', description: 'How many leading actions to sample, default 100.' },
      maxTicks: { type: 'number', description: 'How many sampled ticks to render, default 20.' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      const chunk = String(args.chunk ?? '');
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      try {
        const detail = inspectChunk(path, chunk, {
          maxActions: Number.isFinite(args.maxActions) ? Math.max(1, Math.min(5000, args.maxActions)) : 100,
          maxTicks: Number.isFinite(args.maxTicks) ? Math.max(1, Math.min(500, args.maxTicks)) : 20,
        });
        const lines = [
          `chunk ${detail.chunk}`,
          `  magic         ${detail.magic}`,
          `  action table  ${detail.actions.join(', ')}`,
          `  snapshot      ${detail.snapshotSize} bytes (${Object.keys(detail.snapshotActions).length} action types)`,
          `  action stream starts at byte ${detail.actionStart} of ${detail.totalSize}`,
          `  actions       ${detail.actionCount}   ticks ${detail.ticks}`,
          `  histogram     ${Object.entries(detail.histogram).map(([k, v]) => `${k}=${v}`).join(' ')}`,
          '',
          `sampled ticks (first ${detail.sampleTicks.length}):`,
        ];
        for (const tick of detail.sampleTicks) {
          lines.push(`  t${tick.tick}: ${tick.actions.map((a) => `${a.name}(${a.length})`).join(' ')}`);
        }
        return { ok: true, detail, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Failed to read ${chunk}: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.chunk');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_events',
    description:
      'Extract chat and player-list events from a Flashback replay (MC 26.1-26.3) with tick and timestamp. '
      + 'Decodes system_chat (player chat lines, join/leave notices, death messages, command feedback), signed player_chat '
      + '(sender uuid + plain message), player_info ADD_PLAYER (player_list_add) and player_remove (player_list_remove). '
      + 'Action-bar messages are skipped. Supports fromTick/toTick filtering and limit/offset paging.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      fromTick: { type: 'number', description: 'Only include events at or after this tick (default 0).' },
      toTick: { type: 'number', description: 'Only include events at or before this tick (default end).' },
      limit: { type: 'number', description: 'Maximum events to return, default 50, max 500.' },
      offset: { type: 'number', description: 'Offset into the filtered event list (default 0).' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 50;
      const offset = Number.isFinite(args.offset) ? Math.max(0, Math.floor(args.offset)) : 0;
      const fromTick = Number.isFinite(args.fromTick) ? Math.max(0, Math.floor(args.fromTick)) : undefined;
      const toTick = Number.isFinite(args.toTick) ? Math.max(0, Math.floor(args.toTick)) : undefined;
      try {
        const result = extractEvents(path, { fromTick, toTick, limit, offset });
        const lines = [
          `Replay events: ${path}`,
          `  replay       Flashback protocol ${result.protocolVersion} · ${result.totalTicks} ticks · ${result.scannedChunks} chunks scanned`,
          `  events       ${result.total} total, showing ${result.events.length}`
            + (result.truncated ? ` (more available; offset ${offset + result.events.length})` : ''),
          `  counts       chat ${result.counts.chat} · player_list_add ${result.counts.player_list_add} · player_list_remove ${result.counts.player_list_remove}`,
        ];
        if (result.skippedActionBars > 0) lines.push(`  skipped      ${result.skippedActionBars} action-bar message(s)`);
        if (result.malformedChatPackets > 0) lines.push(`  malformed    ${result.malformedChatPackets} chat packet(s) could not be decoded`);
        if (result.malformedPlayerListPackets > 0) {
          lines.push(`  malformed    ${result.malformedPlayerListPackets} player-list packet(s) could not be decoded`);
        }
        for (const event of result.events) {
          const seconds = (event.tick / 20).toFixed(2);
          lines.push(`  [tick ${event.tick} · ${seconds}s] ${event.text}`);
        }
        if (result.events.length === 0 && result.total === 0) lines.push('  (no matching events)');
        return { ok: true, result, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Event extraction failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.events');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_export',
    description:
      'Plan a Flashback video export from an editor-state scene. Reads Flashback config (resolution, fps, codec, output dir), '
      + 'computes duration/frame estimate from the scene export tick range, and suggests an output path. '
      + 'With execute:true and fromTick/toTick it also writes that In/Out range into the scene (safe backup + verification; '
      + 'requires the game closed / file quiescent unless force). IMPORTANT: this tool does NOT render or encode the video — '
      + 'actual MP4 rendering is performed in-game by Flashback (open replay in editor -> Export).',
    parameters: {
      editorStatePath: { type: 'string', required: true, description: 'Absolute path to the editor state JSON (<uuid>.json).' },
      scene: { type: 'number', description: 'Scene index (default: state.sceneIndex ?? 0).' },
      fromTick: { type: 'number', description: 'Export start tick (inclusive). Required when execute:true.' },
      toTick: { type: 'number', description: 'Export end tick (exclusive). Required when execute:true.' },
      execute: { type: 'boolean', description: 'Write fromTick/toTick into scene.exportStartTicks/exportEndTicks (default false = preview only).' },
      output: { type: 'string', description: 'Suggested video output path (planner only; Flashback export dialog chooses the real file).' },
      force: { type: 'boolean', description: 'Bypass the 35s quiescence lock when writing the range (only if the game is closed).' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.editorStatePath ?? ''));
      if (!existsSync(path)) return { ok: false, message: `Editor state not found: ${path}` };
      const scene = Number.isFinite(args.scene) ? Math.floor(args.scene) : undefined;
      const hasFrom = args.fromTick !== undefined && args.fromTick !== null;
      const hasTo = args.toTick !== undefined && args.toTick !== null;
      if (hasFrom !== hasTo) return { ok: false, message: 'pass both fromTick and toTick (or neither to use the scene export range)' };
      const fromTick = hasFrom ? Number(args.fromTick) : undefined;
      const toTick = hasTo ? Number(args.toTick) : undefined;
      try {
        let wroteRange = null;
        if (args.execute === true) {
          if (!hasFrom) throw new Error('execute:true requires fromTick and toTick');
          wroteRange = writeExportRange(path, {
            fromTick, toTick, scene, force: args.force === true,
          });
        }
        const plan = planVideoExport(path, {
          scene,
          ...(hasFrom ? { fromTick, toTick } : {}),
          ...(typeof args.output === 'string' && args.output.trim() ? { output: args.output.trim() } : {}),
        });
        const lines = [
          `Video export plan: ${path}`,
          `  scene        [${plan.sceneIndex}] ${plan.sceneName ?? ''} · CAMERA tracks ${plan.cameraTracks} · keyframes ${plan.cameraKeyframes} (in range ${plan.cameraKeyframesInRange})`,
          `  range        tick ${plan.fromTick}..${plan.toTick} · ${plan.ticks} ticks = ${plan.durationSeconds.toFixed(2)}s`,
          `  video        ~${plan.estimatedFrames} frames @ ${plan.framerate} fps · ${plan.resolution[0]}x${plan.resolution[1]} · ${plan.container} / ${plan.videoCodec}`
            + (plan.recordAudio ? ` · audio ${plan.audioCodec}` : ' · no audio') + (plan.ssaa ? ' · SSAA' : ''),
          `  output       suggested: ${plan.suggestedOutput}`,
          `  config       ${plan.configPath} (${plan.configFound ? 'found' : 'not found, defaults used'})`,
        ];
        for (const warning of plan.warnings) lines.push(`  warning      ${warning}`);
        if (wroteRange) {
          lines.push(`  range saved  scene ${wroteRange.sceneIndex} export tick ${wroteRange.exportStartTicks}..${wroteRange.exportEndTicks}`);
          if (wroteRange.backup) lines.push(`  backup       ${wroteRange.backup}`);
        } else if (!plan.rangeIsPersisted) {
          lines.push('  note         preview only — pass execute:true to persist fromTick/toTick into the scene export range');
        }
        lines.push('  renderer     Flashback in-game export — this tool does NOT render; open the replay in the Flashback editor and use Export.');
        return { ok: true, result: { ...plan, wroteRange }, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Export plan failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.export');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_trim',
    description:
      'Trim a Flashback replay to a tick range and write a new archive the game can open. '
      + 'Cuts snap to chunk boundaries (chunks are full snapshots, usually 6000 ticks each), '
      + 'so pass approximate times and check the returned actual range. '
      + 'Set execute=false to preview the plan without writing.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      fromTick: { type: 'number', description: 'Inclusive start tick (default 0). Snaps down to a chunk start.' },
      toTick: { type: 'number', description: 'Exclusive end tick (default end of replay). Snaps up to a chunk end.' },
      execute: { type: 'boolean', description: 'Write the trimmed file (default true). false = preview plan only.' },
      output: { type: 'string', description: 'Output path. Default: alongside the source, named <from>-<to>.trimmed.zip.' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      const options = {
        fromTick: Number.isFinite(args.fromTick) ? args.fromTick : 0,
        toTick: Number.isFinite(args.toTick) ? args.toTick : undefined,
        output: typeof args.output === 'string' && args.output.trim() ? args.output.trim() : undefined,
      };
      try {
        if (args.execute === false) {
          const plan = planFlashbackTrim(path, options);
          return { ok: true, plan, message: formatTrimPlan(plan) };
        }
        const result = trimFlashback(path, options);
        return {
          ok: true,
          result,
          message: formatTrimPlan(result)
            + `\n  output       ${result.output}`
            + `\n  size         ${(result.sourceBytes / 1024 / 1024).toFixed(1)} MB -> ${(result.outputBytes / 1024 / 1024).toFixed(1)} MB (x${result.ratio.toFixed(2)})`,
        };
      } catch (error) {
        return { ok: false, message: `Trim failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.trim');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_marker',
    description:
      'Add, change, or delete markers in a Flashback replay. Marker = {description, colour} '
      + 'keyed by tick. Edits are verified by re-parsing before they are applied; an in-place '
      + 'edit keeps a numbered .agent-backup copy (older backups are never overwritten) for rollback.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      set: {
        type: 'string',
        description:
          'JSON array of markers to add/overwrite: [{"tick":5000,"description":"fight starts","colour":16711680}]. '
          + 'colour is optional (default 0xff0000) and must be an integer 0..0xffffff.',
      },
      delete: { type: 'string', description: 'JSON array of ticks to remove, e.g. [198, 278].' },
      output: {
        type: 'string',
        description: 'Write the result to this path instead of editing in place. Omit for in-place (keeps a backup).',
      },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      let ops = {};
      try {
        if (typeof args.set === 'string' && args.set.trim()) ops.set = JSON.parse(args.set);
        if (typeof args.delete === 'string' && args.delete.trim()) ops.delete = JSON.parse(args.delete);
      } catch (error) {
        return { ok: false, message: `Invalid JSON in set/delete: ${error.message}` };
      }
      if (typeof args.output === 'string' && args.output.trim()) ops.output = resolve(args.output.trim());
      try {
        const result = editMarkers(path, ops);
        const lines = [
          `Markers updated: ${result.markersBefore} -> ${result.markers}`,
          `  set:    ${result.applied.set.map(s => `tick ${s.tick}${s.replaced ? ' (overwritten)' : ' (new)'}`).join(', ') || 'none'}`,
          `  delete: ${result.applied.delete.join(', ') || 'none'}`,
          `  output: ${result.output}`,
        ];
        if (result.backup) lines.push(`  backup: ${result.backup} (delete it once you have verified in game)`);
        return { ok: true, result, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Marker edit failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.marker');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_splice',
    description:
      'Keep one or more tick ranges of a Flashback replay and re-assemble the rest in order '
      + '(the "cut out the middle" edit). Ranges snap outward to chunk boundaries. Chunk files '
      + 'are copied verbatim; the block cache stays valid because cache ids are global. '
      + 'Set execute=false to preview the plan.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      segments: {
        type: 'string',
        required: true,
        description:
          'JSON array of ranges to KEEP, in playback order: [{"fromTick":0,"toTick":7200},{"fromTick":24000,"toTick":33670}]. '
          + 'Overlapping ranges are rejected; boundaries snap outward to chunk starts.',
      },
      execute: { type: 'boolean', description: 'Write the spliced file (default true). false = preview plan only.' },
      output: { type: 'string', description: 'Output path. Default: alongside the source, named <name>.spliced.zip.' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      let segments;
      try {
        segments = JSON.parse(String(args.segments ?? ''));
      } catch (error) {
        return { ok: false, message: `Invalid segments JSON: ${error.message}` };
      }
      const output = typeof args.output === 'string' && args.output.trim() ? resolve(args.output.trim()) : undefined;
      try {
        if (args.execute === false) {
          const plan = planFlashbackSplice(path, segments);
          return { ok: true, plan, message: formatSplicePlan(plan) };
        }
        const result = spliceFlashback(path, segments, { output });
        return {
          ok: true,
          result,
          message: formatSplicePlan(result)
            + `\n  output       ${result.output}`
            + `\n  size         ${(result.sourceBytes / 1024 / 1024).toFixed(1)} MB -> ${(result.outputBytes / 1024 / 1024).toFixed(1)} MB (x${result.ratio.toFixed(2)})`,
        };
      } catch (error) {
        return { ok: false, message: `Splice failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.splice');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_camera',
    description:
      'Read or write camera keyframes in a Flashback editor state (<gameDir>/flashback/editor_states/<uuid>.json). '
      + 'Supported keyframe types: camera (position+yaw/pitch/roll), camera_orbit (center+distance), '
      + 'track_entity (follow an entity), freeze (time freeze). '
      + 'SAFETY: the game autosaves this file every 30s and would overwrite foreign writes — '
      + 'writes are refused unless the file is quiescent for 35s. Close the in-game editor first. '
      + 'An in-place write keeps a numbered .agent-backup for rollback.',
    parameters: {
      editorStatePath: {
        type: 'string',
        required: true,
        description: 'Absolute path to the editor state JSON (<uuid>.json inside flashback/editor_states).',
      },
      action: {
        type: 'string',
        required: true,
        description: 'One of: read (dump tracks + keyframes), set (write keyframes), delete (remove keyframes).',
      },
      set: {
        type: 'string',
        description:
          'For action=set: JSON array of {tick, keyframe:{type:"camera", position:[x,y,z], yaw, pitch, roll}} '
          + 'or {type:"camera_orbit", center:[x,y,z], distance} or {type:"track_entity", target:"<uuid>"} '
          + 'or {type:"freeze", freeze:true}. interpolation_type optional (SMOOTH default).',
      },
      delete: {
        type: 'string',
        description: 'For action=delete: JSON array of {tick, type:"camera"} entries.',
      },
      force: { type: 'boolean', description: 'Bypass the 35s quiescence lock check (only if the game is definitely closed).' },
      output: { type: 'string', description: 'Write elsewhere instead of in place (skips the backup).' },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.editorStatePath ?? ''));
      if (!existsSync(path)) return { ok: false, message: `Editor state not found: ${path}` };
      const action = String(args.action ?? 'read');

      if (action === 'read') {
        try {
          const state = readEditorState(path);
          const lines = [
            `Editor state: ${path}`,
            `  scenes       ${state.scenes.length} (current index ${state.sceneIndex ?? 0})`,
            `  usedByPaths  ${(state.usedByPaths ?? []).join(', ') || 'none'}`,
          ];
          state.scenes.forEach((scene, index) => {
            lines.push(`  scene[${index}] "${scene.name}"  export ${scene.exportStartTicks}..${scene.exportEndTicks}`);
            for (const track of scene.keyframeTracks ?? []) {
              const ticks = Object.keys(track.keyframesByTick ?? {});
              lines.push(`    ${track.keyframeType}  enabled=${track.enabled ?? true}  keyframes@${ticks.length ? ticks.join(',') : '(none)'}`);
            }
          });
          return { ok: true, state, message: lines.join('\n') };
        } catch (error) {
          return { ok: false, message: `Failed to read editor state: ${error.message}` };
        }
      }

      let ops = {};
      try {
        if (typeof args.set === 'string' && args.set.trim()) ops.set = JSON.parse(args.set);
        if (typeof args.delete === 'string' && args.delete.trim()) ops.delete = JSON.parse(args.delete);
      } catch (error) {
        return { ok: false, message: `Invalid JSON in set/delete: ${error.message}` };
      }
      if (typeof args.output === 'string' && args.output.trim()) ops.output = resolve(args.output.trim());
      if (args.force === true) ops.force = true;

      try {
        const result = writeKeyframes(path, ops);
        const lines = [
          `Keyframes updated:`,
          `  set:    ${result.applied.set.map(s => `tick ${s.tick} ${s.type}${s.replaced ? ' (overwritten)' : ' (new)'}`).join(', ') || 'none'}`,
          `  delete: ${result.applied.delete.map(d => `tick ${d.tick} ${d.type}`).join(', ') || 'none'}`,
          `  output: ${result.output}`,
        ];
        if (result.backup) lines.push(`  backup: ${result.backup}`);
        lines.push(`  tracks: ${result.tracks.map(t => `${t.type}:${t.keyframes}`).join(' ')}`);
        lines.push(`  NOTE: open the replay in Flashback to see the new keyframes; keep the game closed while editing.`);
        return { ok: true, result, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Keyframe write failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.camera');

  ctx.effect(() => ctx.tools.register({
    name: 'mc_replay_blocks',
    description:
      'Decode actual block composition from a Flashback replay: parses level chunk packets '
      + 'in level_chunk_cache / level_chunk_caches/ (all shards) and reports per-chunk block histograms '
      + '(which blocks, how many). '
      + 'Bundled state-id tables cover MC 26.1, 26.2 and 26.3 (selected by the '
      + 'replay protocol); state ids outside the chosen table appear as unknown_state_N. '
      + 'The first N packets are usually the spawn area.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path to the Flashback replay archive.' },
      maxPackets: {
        type: 'number',
        description: 'How many chunk packets to decode (default 8, max 64). Each packet = one 16x16xH world chunk.',
      },
    },
    output: textOutput((value) => value.message),
    async execute(args = {}) {
      const path = resolve(String(args.path ?? ''));
      if (!existsSync(path)) return { ok: false, message: `File not found: ${path}` };
      const maxPackets = Number.isFinite(args.maxPackets)
        ? Math.max(1, Math.min(64, Math.floor(args.maxPackets))) : 8;
      try {
        const result = scanBlocks(path, { maxPackets });
        const cacheLabel = result.cacheEntries.length > 1
          ? `${result.cacheEntries.length} cache shards (${result.cacheEntry}, ...)`
          : result.cacheEntry;
        const lines = [
          `Block scan: ${cacheLabel} (${(result.cacheBytes / 1024 / 1024).toFixed(1)} MB)`,
          `  decoded      ${result.decoded} chunk packet(s), ${result.skipped} skipped`,
          `  mapping      ${result.blockTable} — state ids outside this table show as unknown_state_N`,
        ];
        for (const chunk of result.chunks) {
          const note = chunk.undecodableSections > 0
            ? ` (${chunk.undecodableSections} section(s) undecodable)` : '';
          lines.push(`chunk (${chunk.x},${chunk.z})${note}:`);
          if (chunk.topBlocks.length === 0) {
            lines.push('  (no sections decoded)');
            continue;
          }
          const total = chunk.topBlocks.reduce((sum, b) => sum + b.count, 0);
          for (const b of chunk.topBlocks.slice(0, 8)) {
            const pct = ((b.count / total) * 100).toFixed(1);
            lines.push(`  ${b.name.padEnd(28)} ${String(b.count).padStart(7)}  ${pct}%`);
          }
        }
        return { ok: true, result, message: lines.join('\n') };
      } catch (error) {
        return { ok: false, message: `Block scan failed: ${error.message}` };
      }
    },
  }), 'mc-replay-tools.blocks');

  // ── REST surface for the Web panel ─────────────────────────────────────
  const webServer = ctx.webServer ?? ctx.get('webServer');
  if (!webServer) return;

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };

  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: '/api/mc-replay',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://dsh.local');
        const route = url.pathname;

        if (req.method === 'GET' && route === '/api/mc-replay/find') {
          const rootParam = url.searchParams.get('root');
          let roots;
          if (rootParam) {
            const root = resolve(rootParam);
            if (!existsSync(root)) throw httpProblem(404, `root directory not found: ${root}`);
            if (!statSync(root).isDirectory()) throw httpProblem(400, `root is not a directory: ${root}`);
            roots = [root];
          }
          const result = findReplays({
            roots,
            query: url.searchParams.get('q') ?? '',
            limit: 40,
          });
          return send(res, 200, { ok: true, ...result });
        }

        if (req.method === 'GET' && route === '/api/mc-replay/analyze') {
          const path = requireFilePath(url.searchParams.get('path'));
          const analysis = userInput(() => analyzeCached(path, { scanChunks: url.searchParams.get('fast') !== '1' }));
          return send(res, 200, { ok: true, analysis });
        }

        // Chat/system events: GET ?path=&from=&to=&limit=&offset=
        if (req.method === 'GET' && route === '/api/mc-replay/events') {
          const path = requireFilePath(url.searchParams.get('path'));
          const fromTick = finiteNumber(url.searchParams.get('from'), 'from', undefined);
          const toTick = finiteNumber(url.searchParams.get('to'), 'to', undefined);
          const limit = Math.max(1, Math.min(500, Math.floor(finiteNumber(url.searchParams.get('limit'), 'limit', 50))));
          const offset = Math.max(0, Math.floor(finiteNumber(url.searchParams.get('offset'), 'offset', 0)));
          const result = userInput(() => extractEvents(path, { fromTick, toTick, limit, offset }));
          return send(res, 200, { ok: true, result });
        }

        // Trim preview: chunk-aligned plan, nothing written.
        if (req.method === 'GET' && route === '/api/mc-replay/trim-plan') {
          const path = requireFilePath(url.searchParams.get('path'));
          const fromTick = finiteNumber(url.searchParams.get('from'), 'from', 0);
          const toTick = finiteNumber(url.searchParams.get('to'), 'to', undefined);
          if (toTick !== undefined && toTick <= fromTick) {
            throw httpProblem(400, 'empty range: toTick must be greater than fromTick');
          }
          const plan = userInput(() => planFlashbackTrim(path, { fromTick, toTick }));
          return send(res, 200, { ok: true, plan: { ...plan, newMetadata: undefined } });
        }

        // Trim execution: POST body { path, fromTick, toTick, output? }.
        if (req.method === 'POST' && route === '/api/mc-replay/trim') {
          const body = requireJsonObject(await readJsonBody(req, 1024 * 1024));
          const path = requireFilePath(body.path);
          const fromTick = finiteNumber(body.fromTick, 'fromTick', 0);
          const toTick = finiteNumber(body.toTick, 'toTick', undefined);
          if (toTick !== undefined && toTick <= fromTick) {
            throw httpProblem(400, 'empty range: toTick must be greater than fromTick');
          }
          const output = optionalOutputPath(body.output);
          const result = userInput(() => trimFlashback(path, { fromTick, toTick, output }));
          return send(res, 200, {
            ok: true,
            result: { ...result, newMetadata: undefined, plan: undefined },
          });
        }

        // Marker editing: POST body { path, set:[{tick,description,colour?}], delete:[tick], output? }.
        if (req.method === 'POST' && route === '/api/mc-replay/markers') {
          const body = requireJsonObject(await readJsonBody(req, 1024 * 1024));
          const path = requireFilePath(body.path);
          const ops = {};
          if (body.set !== undefined) {
            if (!Array.isArray(body.set)) throw httpProblem(400, 'set must be an array');
            ops.set = body.set;
          }
          if (body.delete !== undefined) {
            if (!Array.isArray(body.delete)) throw httpProblem(400, 'delete must be an array');
            ops.delete = body.delete;
          }
          if ((ops.set?.length ?? 0) === 0 && (ops.delete?.length ?? 0) === 0) {
            throw httpProblem(400, 'set or delete must be a non-empty array');
          }
          const output = optionalOutputPath(body.output);
          if (output !== undefined) ops.output = output;
          const result = userInput(() => editMarkers(path, ops));
          return send(res, 200, { ok: true, result });
        }

        // Splice preview: chunk-aligned multi-range plan, nothing written.
        if (req.method === 'GET' && route === '/api/mc-replay/splice-plan') {
          const path = requireFilePath(url.searchParams.get('path'));
          let segments;
          try {
            segments = JSON.parse(url.searchParams.get('segments') ?? '');
          } catch (error) {
            throw httpProblem(400, `invalid segments JSON: ${error.message}`);
          }
          if (!Array.isArray(segments) || segments.length === 0) {
            throw httpProblem(400, 'segments must be a non-empty array of {fromTick, toTick}');
          }
          const plan = userInput(() => planFlashbackSplice(path, segments));
          return send(res, 200, { ok: true, plan: { ...plan, newMetadata: undefined } });
        }

        // Splice execution: POST body { path, segments:[{fromTick,toTick}...], output? }.
        if (req.method === 'POST' && route === '/api/mc-replay/splice') {
          const body = requireJsonObject(await readJsonBody(req, 1024 * 1024));
          const path = requireFilePath(body.path);
          if (!Array.isArray(body.segments) || body.segments.length === 0) {
            throw httpProblem(400, 'segments must be a non-empty array of {fromTick, toTick}');
          }
          const output = optionalOutputPath(body.output);
          const result = userInput(() => spliceFlashback(path, body.segments, { output }));
          return send(res, 200, { ok: true, result: { ...result, newMetadata: undefined } });
        }

        return send(res, 404, { ok: false, error: `unknown route ${route}` });
      } catch (error) {
        const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
        return send(res, status, { ok: false, error: error.message });
      }
    },
  }), 'mc-replay-tools.routes');
}

function httpProblem(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/** Resolve a required REST path and make sure it is a regular file. */
function requireFilePath(value) {
  if (typeof value !== 'string' || value.trim() === '') throw httpProblem(400, 'path is required');
  const path = resolve(value.trim());
  if (!existsSync(path)) throw httpProblem(404, `file not found: ${path}`);
  if (!statSync(path).isFile()) throw httpProblem(400, `not a file: ${path}`);
  return path;
}

/** Resolve an optional output path; undefined means "use the library default". */
function optionalOutputPath(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw httpProblem(400, 'output must be a non-empty path string when provided');
  }
  return resolve(value.trim());
}

/** Parse a finite number REST parameter; empty/undefined uses the fallback. */
function finiteNumber(value, name, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw httpProblem(400, `${name} must be a finite number`);
  return number;
}

function requireJsonObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw httpProblem(400, 'request body must be a JSON object');
  }
  return body;
}

/** Turn validation errors from the plan/edit libraries into HTTP 400. */
function userInput(fn) {
  try {
    return fn();
  } catch (error) {
    if (error.statusCode !== undefined || typeof error.code === 'string') throw error;
    throw httpProblem(400, error.message);
  }
}

/** Read a JSON request body with a size cap. */
function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(httpProblem(413, `request body too large (>${maxBytes} bytes)`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch (error) { reject(httpProblem(400, `invalid JSON body: ${error.message}`)); }
    });
    req.on('error', reject);
  });
}
