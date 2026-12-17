#!/usr/bin/env node
/**
 * Export a Flashback replay scene to MP4 through the in-game FlashbackMCP
 * bridge (Minecraft + Flashback + FlashbackMCP must be running once).
 *
 * This is the resident-render-daemon CLI: start the game once, then run this
 * script as many times as needed. The game is not launched by this script.
 *
 * Usage:
 *   node scripts/export-mp4.mjs [--replay <name-or-path>] [--output <file.mp4>]
 *     [--from-tick N] [--to-tick N] [--width N] [--height N] [--fps N]
 *     [--encoder N] [--codec H264] [--container MP4] [--bitrate 20m]
 *     [--no-audio|--audio] [--no-gui|--gui] [--ssaa] [--overwrite]
 *     [--no-wait] [--timeout seconds]
 *
 * Without --from-tick/--to-tick the scene's stored export range is used
 * (exportStartTicks/exportEndTicks from the Flashback editor state).
 */

import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import {
  callFlashback, flashbackStatus, waitForExport, FlashbackBridgeError,
} from '../lib/flashback-bridge.js';

const HELP = `Usage: node scripts/export-mp4.mjs [options]

  --replay <file|path|uuid>   Replay to open first (omit to use the already open replay)
  --output <file.mp4>         Output path (default: Flashback's export dialog default)
  --from-tick <N>             Export start tick (default: scene export range)
  --to-tick <N>               Export end tick (default: scene export range)
  --width <N> --height <N>    Video resolution (default: Flashback export settings)
  --fps <N>                   Frame rate
  --codec <H264|H265|AV1|...> Video codec (default: Flashback export settings / H264)
  --container <MP4|...>       Container (default MP4 when --output is .mp4)
  --encoder <name>            Specific FFmpeg encoder, e.g. h264_nvenc / h264_amf / libx264
  --bitrate <bits|20m>        Bitrate (default: Flashback export settings)
  --audio / --no-audio        Enable/disable audio
  --gui / --no-gui            Show/hide the in-game HUD
  --ssaa                      Supersampled anti-aliasing (double resolution)
  --overwrite                 Replace an existing output file
  --no-wait                   Start rendering and return immediately
  --timeout <seconds>         Maximum wait for rendering to finish (default 1800)
  --help
`;

function fail(message) {
  console.error(`export-mp4: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { wait: true, overwrite: false, timeoutSeconds: 1800 };
  const take = (i, name) => {
    if (i + 1 >= argv.length) fail(`${name} needs a value`);
    return argv[i + 1];
  };
  const number = (raw, name) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) fail(`${name} must be a number, got ${raw}`);
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--help': case '-h': console.log(HELP); process.exit(0); break;
      case '--replay': opts.replay = take(i, arg); i += 1; break;
      case '--output': opts.output = take(i, arg); i += 1; break;
      case '--from-tick': opts.fromTick = number(take(i, arg), arg); i += 1; break;
      case '--to-tick': opts.toTick = number(take(i, arg), arg); i += 1; break;
      case '--width': opts.width = number(take(i, arg), arg); i += 1; break;
      case '--height': opts.height = number(take(i, arg), arg); i += 1; break;
      case '--fps': case '--framerate': opts.framerate = number(take(i, arg), arg); i += 1; break;
      case '--codec': opts.codec = take(i, arg); i += 1; break;
      case '--container': opts.container = take(i, arg); i += 1; break;
      case '--encoder': opts.encoder = take(i, arg); i += 1; break;
      case '--bitrate': opts.bitrate = take(i, arg); i += 1; break;
      case '--audio': opts.audio = true; break;
      case '--no-audio': opts.audio = false; break;
      case '--gui': opts.noGui = false; break;
      case '--no-gui': opts.noGui = true; break;
      case '--ssaa': opts.ssaa = true; break;
      case '--overwrite': opts.overwrite = true; break;
      case '--no-wait': opts.wait = false; break;
      case '--timeout': opts.timeoutSeconds = number(take(i, arg), arg); i += 1; break;
      default: fail(`unknown option: ${arg} (use --help)`);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if ((opts.fromTick === undefined) !== (opts.toTick === undefined)) {
    fail('pass both --from-tick and --to-tick (or neither to use the scene export range)');
  }
  if (opts.fromTick !== undefined && (!Number.isInteger(opts.fromTick) || !Number.isInteger(opts.toTick)
    || opts.fromTick < 0 || opts.toTick <= opts.fromTick)) {
    fail('export range must be non-negative integers with toTick > fromTick');
  }

  let status = await flashbackStatus({ timeoutMs: 30_000 });
  if (status.state === 'exporting') fail('an export is already running in Minecraft; wait for it to finish');

  if (opts.replay) {
    const listed = await callFlashback('list_replays', {}, { timeoutMs: 60_000 });
    const requested = opts.replay;
    const wantedPath = requested.includes('\\') || requested.includes('/') ? resolve(requested).toLowerCase() : null;
    const target = listed.replays.find((r) => r.file === requested || r.name === requested || r.uuid === requested
      || (wantedPath !== null && resolve(r.path).toLowerCase() === wantedPath));
    if (!target) {
      fail(`replay not found in ${listed.replay_folder}: ${requested}\n`
        + 'Pass a replay file name from that folder (or its absolute path/uuid).');
    }
    if (status.state === 'replay' && status.replay?.uuid === target.uuid) {
      console.log(`already open: ${target.file} (${target.uuid})`);
    } else {
      console.log(`opening replay: ${target.file} ...`);
      status = await callFlashback('open_replay', { name: target.file }, { timeoutMs: 10 * 60_000 });
      console.log(`opened: ${target.file} (${status.replay?.total_ticks ?? target.total_ticks} ticks)`);
    }
  }

  if (status.state !== 'replay') {
    fail(`no replay is open (game state: ${status.state}). Pass --replay <file> to open one.`);
  }
  if (status.fullscreen) {
    fail('Minecraft is fullscreen; Flashback cannot export in fullscreen. Press F11 for windowed mode and retry.');
  }

  let timeline = null;
  try {
    timeline = await callFlashback('get_timeline', { include_keyframes: false }, { timeoutMs: 30_000 });
  } catch (error) {
    console.warn(`warning: could not read timeline: ${error.message}`);
  }
  const storedRange = timeline?.export_range ?? null;
  const startTick = opts.fromTick ?? storedRange?.start_tick;
  const endTick = opts.toTick ?? storedRange?.end_tick;
  if (!(Number.isInteger(startTick) && Number.isInteger(endTick) && endTick > startTick)) {
    fail('export range is not set. Pass --from-tick/--to-tick or set In/Out in the Flashback editor.');
  }

  const args = {
    wait: false,
    overwrite: opts.overwrite,
    start_tick: startTick,
    end_tick: endTick,
  };
  if (opts.output) {
    const output = resolve(opts.output);
    if (dirname(output) && !existsSync(dirname(output))) mkdirSync(dirname(output), { recursive: true });
    args.output = output;
    args.container = opts.container ?? (/\.mp4$/i.test(output) ? 'MP4' : undefined);
  } else if (opts.container) {
    args.container = opts.container;
  }
  if (args.container === undefined) delete args.container;
  if (opts.width !== undefined) args.width = Math.round(opts.width);
  if (opts.height !== undefined) args.height = Math.round(opts.height);
  if (opts.framerate !== undefined) args.framerate = opts.framerate;
  if (opts.codec !== undefined) args.codec = opts.codec;
  if (opts.encoder !== undefined) args.encoder = opts.encoder;
  if (opts.bitrate !== undefined) args.bitrate = opts.bitrate;
  if (opts.audio !== undefined) args.record_audio = opts.audio;
  if (opts.noGui !== undefined) args.no_gui = opts.noGui;
  if (opts.ssaa) args.ssaa = true;

  console.log(`starting export: ticks ${startTick}..${endTick}`
    + (args.output ? ` -> ${args.output}` : ' -> Flashback default output'));
  const started = await callFlashback('export_video', args, { timeoutMs: 120_000 });
  console.log(`export started: ${JSON.stringify({
    width: started.width, height: started.height, framerate: started.framerate,
    start_tick: started.start_tick, end_tick: started.end_tick,
    codec: started.codec, encoder: started.encoder, bitrate: started.bitrate,
    audio: started.audio, output: started.output,
  })}`);

  if (!opts.wait) {
    console.log('returning without waiting (--no-wait). Poll with: flashback_status');
    return;
  }

  let lastLine = '';
  const finalStatus = await waitForExport({
    timeoutMs: opts.timeoutSeconds * 1000,
    pollMs: 1000,
    onStatus(s) {
      let line = `state=${s.state}`;
      const info = s.export ?? s.exporting;
      if (info) {
        const done = info.frames_done ?? info.framesDone;
        const total = info.frames_total ?? info.framesTotal;
        if (done !== undefined && total !== undefined) line += ` frames ${done}/${total}`;
        else line += ` ${JSON.stringify(info)}`;
      }
      if (line !== lastLine) { console.log(line); lastLine = line; }
    },
  });

  const last = finalStatus.last_export ?? null;
  console.log(`export finished: ${JSON.stringify(last)}`);
  const output = last?.output;
  if (output && existsSync(output)) {
    console.log(`MP4 ready: ${output} (${statSync(output).size} bytes)`);
  } else if (output) {
    console.warn(`warning: reported output does not exist yet: ${output}`);
  } else {
    console.warn('warning: export finished but FlashbackMCP reported no output path');
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof FlashbackBridgeError) fail(error.message);
  fail(error?.stack ?? String(error));
}
