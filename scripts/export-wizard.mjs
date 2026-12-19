#!/usr/bin/env node
/**
 * Interactive MP4 export wizard.
 *
 * 1. Lists the Flashback replays in a Minecraft instance (with duration and any
 *    existing camera-keyframe / export range).
 * 2. Lets the user pick a replay and a time range (tick or mm:ss / hh:mm:ss).
 * 3. If the FlashbackMCP bridge is not reachable, auto-launches Minecraft
 *    through a supported PCL launcher or a launcher-exported .bat/.cmd
 *    launch script (scripts/launch-pcl.ps1).
 * 4. Runs scripts/export-mp4.mjs, which opens the replay, starts the Flashback
 *    export, polls progress and verifies the MP4.
 *
 * Usage: node scripts/export-wizard.mjs [--game-dir <versionDir>] [--dry-run]
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

import { openArchive } from '../lib/zip.js';
import { readEditorState } from '../lib/editor-state.js';
import { flashbackStatus } from '../lib/flashback-bridge.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const DEFAULT_GAME_DIR = process.env.MC_REPLAY_GAME_DIR || 'D:\\mc\\.minecraft\\versions\\26.2-Fabric_0.19.3';
const DEFAULT_PCL = process.env.PCL_EXE || 'D:\\mc\\PCL-Living-Fork-1.6.2.exe';

function usage() {
  console.log(`Usage: node scripts/export-wizard.mjs [options]

  --game-dir <dir>   Minecraft version directory (default: ${DEFAULT_GAME_DIR})
  --pcl-path <exe>   Launcher executable used for auto-launch. Supported: PCL Living Fork,
                     official Plain Craft Launcher 2, PCL2 CE. Default: $PCL_EXE, else
                     ${DEFAULT_PCL}, else the first supported launcher found beside .minecraft
  --launch-script <bat>  Run an exported launcher script (.bat/.cmd) instead of PCL UI
                     automation. Works with any launcher that can export a launch script.
                     Exported scripts may contain your account access token: keep private.
  --java <exe>       Java executable for a launch script (sets MC_REPLAY_JAVA).
                     Optional: the portable bundle defaults to its bundled runtime.
  --width <N>        Video width (default 1920)
  --height <N>       Video height (default 1080)
  --fps <N>          Frame rate (default 60)
  --timeout <s>      Export wait timeout in seconds (default 1800)
  --no-launch        Never auto-launch the game
  --dry-run          Print the planned export command and exit (no launch/export)
  --help
`);
}

function parseOptions(argv) {
  const opts = {
    gameDir: DEFAULT_GAME_DIR,
    pclPath: process.env.PCL_EXE || null,
    launchScript: process.env.MC_REPLAY_LAUNCH_SCRIPT || null,
    javaPath: process.env.MC_REPLAY_JAVA || null,
    width: 1920,
    height: 1080,
    fps: 60,
    timeoutSeconds: 1800,
    autoLaunch: true,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--help': case '-h': usage(); process.exit(0); break;
      case '--game-dir': opts.gameDir = resolve(value()); break;
      case '--pcl-path': opts.pclPath = value(); break;
      case '--launch-script': opts.launchScript = resolve(value()); break;
      case '--java': opts.javaPath = resolve(value()); break;
      case '--width': opts.width = Number(value()); break;
      case '--height': opts.height = Number(value()); break;
      case '--fps': case '--framerate': opts.fps = Number(value()); break;
      case '--timeout': opts.timeoutSeconds = Number(value()); break;
      case '--no-launch': opts.autoLaunch = false; break;
      case '--dry-run': opts.dryRun = true; break;
      default: throw new Error(`unknown option: ${arg} (use --help)`);
    }
  }
  for (const key of ['width', 'height', 'fps', 'timeoutSeconds']) {
    if (!Number.isFinite(opts[key]) || opts[key] <= 0) throw new Error(`${key} must be a positive number`);
  }
  return opts;
}

/** Find supported PCL launchers next to the .minecraft folder (e.g. D:\mc). */
function findInstalledLaunchers(gameDir) {
  const root = dirname(dirname(dirname(gameDir)));
  let files = [];
  try { files = readdirSync(root).filter((f) => /\.exe$/i.test(f)); } catch { return []; }
  const families = [
    ['living-fork', /^PCL-Living-Fork.*\.exe$/i],
    ['official', /^Plain Craft Launcher(?: 2)?\.exe$/i],
    ['ce', /^PCL2_CE.*\.exe$/i],
  ];
  const found = [];
  for (const [kind, re] of families) {
    for (const file of files) {
      if (re.test(file)) found.push({ kind, path: join(root, file), name: file });
    }
  }
  return found;
}

function pickLauncher(opts) {
  if (opts.pclPath) return opts.pclPath;
  if (existsSync(DEFAULT_PCL)) return DEFAULT_PCL;
  const installed = findInstalledLaunchers(opts.gameDir);
  const preferred = installed.find((l) => l.kind === 'living-fork')
    ?? installed.find((l) => l.kind === 'official')
    ?? installed.find((l) => l.kind === 'ce')
    ?? installed[0];
  return preferred?.path ?? DEFAULT_PCL;
}

function fmtDuration(seconds) {
  if (!Number.isFinite(seconds)) return '?';
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function fmtBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function scanReplays(gameDir) {
  const replayDir = join(gameDir, 'flashback', 'replays');
  if (!existsSync(replayDir)) throw new Error(`Replay folder not found: ${replayDir}`);
  const files = readdirSync(replayDir).filter((f) => /\.zip$/i.test(f));
  const rows = [];
  for (const file of files) {
    const path = join(replayDir, file);
    try {
      const stat = statSync(path);
      const archive = openArchive(path);
      const meta = archive.readJson('metadata.json');
      const row = {
        file, path, mtimeMs: stat.mtimeMs, sizeBytes: stat.size,
        uuid: meta.uuid, name: meta.name ?? file, world: meta.world_name ?? '',
        version: meta.version_string ?? '?', ticks: meta.total_ticks ?? 0,
        markers: Object.keys(meta.markers ?? {}).length,
        cameraFirst: null, cameraLast: null, exportRange: null,
      };
      const editorPath = join(gameDir, 'flashback', 'editor_states', `${meta.uuid}.json`);
      if (existsSync(editorPath)) {
        try {
          const state = readEditorState(editorPath);
          const scene = state.scenes[state.sceneIndex ?? 0];
          if (scene) {
            const ticks = [];
            for (const track of scene.keyframeTracks ?? []) {
              if (track.keyframeType === 'CAMERA') ticks.push(...Object.keys(track.keyframesByTick ?? {}).map(Number));
            }
            if (ticks.length) { row.cameraFirst = Math.min(...ticks); row.cameraLast = Math.max(...ticks); }
            if (scene.exportStartTicks >= 0 && scene.exportEndTicks > scene.exportStartTicks) {
              row.exportRange = { start: scene.exportStartTicks, end: scene.exportEndTicks };
            }
          }
        } catch { /* ignore malformed editor state for listing */ }
      }
      rows.push(row);
    } catch (error) {
      rows.push({ file, path, mtimeMs: statSync(path).mtimeMs, sizeBytes: statSync(path).size, error: error.message });
    }
  }
  rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return rows;
}

/** Parse user tick input: plain integer or t123 = ticks; 1:23.5 / 1:02:03 = time; 30s = seconds. */
function parseTickInput(text) {
  const s = text.trim().toLowerCase();
  if (/^t\d+$/.test(s)) return Number(s.slice(1));
  if (/^\d+$/.test(s)) return Number(s);
  if (/^\d+(\.\d+)?s$/.test(s)) return Math.round(Number(s.slice(0, -1)) * 20);
  if (/^\d+(\.\d+)?m$/.test(s)) return Math.round(Number(s.slice(0, -1)) * 60 * 20);
  if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(s)) {
    const parts = s.split(':').map(Number);
    let seconds = 0;
    for (const part of parts) seconds = seconds * 60 + part;
    return Math.round(seconds * 20);
  }
  throw new Error('invalid value (use ticks like 1211, t1211, mm:ss, hh:mm:ss, 30s or 1m)');
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  console.log('MC Replay Tools — MP4 导出向导');
  console.log(`实例目录: ${opts.gameDir}`);
  console.log(`输出规格: ${opts.width}x${opts.height} @ ${opts.fps}fps, H.264 MP4, 音频开, 隐藏 HUD\n`);

  const rows = scanReplays(opts.gameDir);
  if (rows.length === 0) { console.error('没有找到录像（*.zip）'); process.exit(1); }
  console.log('选择要导出的录像：');
  rows.forEach((row, i) => {
    const duration = row.ticks ? `${fmtDuration(row.ticks / 20)} (${row.ticks} ticks)` : '?';
    const cam = row.cameraFirst !== null ? ` · camera ${row.cameraFirst}..${row.cameraLast}` : '';
    const range = row.exportRange ? ` · 导出范围 ${row.exportRange.start}..${row.exportRange.end}` : '';
    const err = row.error ? ` · 读取失败: ${row.error}` : '';
    console.log(`  [${String(i + 1).padStart(2)}] ${row.file}  ${duration}  ${fmtBytes(row.sizeBytes)}  ${fmtDate(row.mtimeMs)}${cam}${range}${err}`);
  });
  console.log('');

  const rl = readline.createInterface({ input, output });
  try {
    let replay = null;
    while (!replay) {
      const answer = (await rl.question('输入录像序号（回车取消）: ')).trim();
      if (!answer) { console.log('已取消。'); return; }
      const index = Number(answer);
      if (Number.isInteger(index) && index >= 1 && index <= rows.length) replay = rows[index - 1];
      else {
        const norm = answer.replaceAll('\\', '/').toLowerCase();
        replay = rows.find((row) => row.file.toLowerCase() === norm || row.path.replaceAll('\\', '/').toLowerCase() === norm);
      }
      if (!replay) console.log('无效序号；请输入列表中的数字。');
      else if (replay.error) { console.log(`该录像无法读取: ${replay.error}`); replay = null; }
    }

    console.log(`\n已选: ${replay.file} · ${replay.version} · ${replay.ticks} ticks (${fmtDuration(replay.ticks / 20)})`);
    console.log(`世界: ${replay.world || '-'} · 玩家 marker: ${replay.markers}`);
    if (replay.cameraFirst !== null) console.log(`CAMERA 关键帧: ${replay.cameraFirst}..${replay.cameraLast}`);
    console.log('时间范围可输入: 纯数字=tick (如 1211)，t1211=tick，1:30=分:秒，1:02:03=时:分:秒，30s=秒\n');

    let defaultStart = 0;
    let defaultEnd = replay.ticks;
    if (replay.exportRange) { defaultStart = replay.exportRange.start; defaultEnd = replay.exportRange.end; }
    else if (replay.cameraFirst !== null) { defaultStart = replay.cameraFirst; defaultEnd = Math.min(replay.ticks, replay.cameraLast); }

    let startTick;
    let endTick;
    for (;;) {
      const startRaw = (await rl.question(`起始 [默认 ${defaultStart} = ${fmtDuration(defaultStart / 20)}]: `)).trim();
      if (startRaw === 'q') { console.log('已取消。'); return; }
      try { startTick = startRaw ? parseTickInput(startRaw) : defaultStart; } catch (error) { console.log(`起始值无效: ${error.message}`); continue; }
      const endRaw = (await rl.question(`结束（不含）[默认 ${defaultEnd} = ${fmtDuration(defaultEnd / 20)}]: `)).trim();
      if (endRaw === 'q') { console.log('已取消。'); return; }
      try { endTick = endRaw ? parseTickInput(endRaw) : defaultEnd; } catch (error) { console.log(`结束值无效: ${error.message}`); continue; }
      if (!Number.isInteger(startTick) || !Number.isInteger(endTick) || startTick < 0 || endTick > replay.ticks || endTick <= startTick) {
        console.log(`范围无效：需 0 ≤ start < end ≤ ${replay.ticks} ticks，请重输。`);
        continue;
      }
      break;
    }
    console.log(`范围: tick ${startTick}..${endTick} = ${((endTick - startTick) / 20).toFixed(2)} 秒\n`);

    const base = replay.file.replace(/\.zip$/i, '');
    let outputPath = join(ROOT, 'exports', `${base}-${startTick}-${endTick}-${opts.height}p${opts.fps}.mp4`);
    let overwrite = false;
    for (;;) {
      const outRaw = (await rl.question(`输出路径 [默认 ${outputPath}]: `)).trim();
      if (outRaw === 'q') { console.log('已取消。'); return; }
      if (outRaw) outputPath = resolve(outRaw);
      if (!existsSync(outputPath)) break;
      const yn = (await rl.question(`文件已存在，覆盖？(y/N): `)).trim().toLowerCase();
      if (yn === 'y' || yn === 'yes') { overwrite = true; break; }
      console.log('请换一个输出路径。');
    }
    rl.close();

    const cliArgs = [
      join(HERE, 'export-mp4.mjs'),
      '--replay', replay.file,
      '--output', outputPath,
      '--from-tick', String(startTick),
      '--to-tick', String(endTick),
      '--width', String(opts.width),
      '--height', String(opts.height),
      '--fps', String(opts.fps),
      '--audio', '--no-gui',
      '--timeout', String(opts.timeoutSeconds),
      ...(overwrite ? ['--overwrite'] : []),
    ];
    if (opts.dryRun) {
      console.log('\n[dry-run] 计划运行:');
      console.log(`  ${process.execPath} ${cliArgs.map((a) => JSON.stringify(a)).join(' ')}`);
      return;
    }

    let status = null;
    try { status = await flashbackStatus({ timeoutMs: 2500 }); } catch { /* not running */ }
    if (!status) {
      if (!opts.autoLaunch) { console.error('FlashbackMCP bridge 不可用，且已指定 --no-launch。请先启动游戏。'); process.exitCode = 1; return; }
      let launchScript = opts.launchScript;
      if (!launchScript && !opts.pclPath) {
        const portableScript = join(opts.gameDir, 'launch-offline.cmd');
        if (existsSync(portableScript)) launchScript = portableScript;
      }
      let launcherArgs;
      if (launchScript) {
        if (!existsSync(launchScript)) {
          console.error(`启动脚本不存在: ${launchScript}`);
          process.exitCode = 1; return;
        }
        console.log(`游戏未运行，使用启动脚本启动 Minecraft: ${launchScript}`);
        launcherArgs = ['-LaunchScript', launchScript, '-VersionName', basename(opts.gameDir)];
      } else {
        const launcherPath = pickLauncher(opts);
        if (!existsSync(launcherPath)) {
          console.error('游戏未运行，且没有找到可用的 PCL 启动器。请用 --pcl-path 指定 Plain Craft Launcher 2.exe / PCL2_CE_Release_x64.exe / PCL-Living-Fork，或用 --launch-script 指定启动器导出的 .bat/.cmd 启动脚本。');
          process.exitCode = 1; return;
        }
        console.log(`游戏未运行，自动通过启动器启动 Minecraft: ${launcherPath}`);
        launcherArgs = ['-PclPath', launcherPath, '-VersionName', basename(opts.gameDir)];
      }
      const launch = spawnSync('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'launch-pcl.ps1'),
        ...launcherArgs, '-TimeoutSeconds', '300',
      ], { stdio: 'inherit', env: { ...process.env, ...(opts.javaPath ? { MC_REPLAY_JAVA: opts.javaPath } : {}) } });
      if (launch.status !== 0) { console.error(`自动启动失败（退出码 ${launch.status}）`); process.exitCode = launch.status || 1; return; }
      const deadline = Date.now() + 6 * 60_000;
      process.stdout.write('等待 FlashbackMCP bridge');
      while (Date.now() < deadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 2000));
        try { status = await flashbackStatus({ timeoutMs: 2500 }); break; } catch { process.stdout.write('.'); }
      }
      process.stdout.write('\n');
      if (!status) { console.error('等待 bridge 超时。请检查游戏是否启动并已启用 FlashbackMCP。'); process.exitCode = 1; return; }
    }
    if (status.state === 'exporting') {
      console.error('Minecraft 正在导出其他任务，请等它结束后再运行向导。');
      process.exitCode = 1; return;
    }
    console.log(`游戏已就绪：${status.minecraft_version} · Flashback ${status.flashback_version} · state=${status.state}`);
    if (status.fullscreen) { console.error('Minecraft 当前是全屏；Flashback 不支持全屏导出，请按 F11 切到窗口模式后重试。'); process.exitCode = 1; return; }

    console.log('\n开始导出...\n');
    const result = spawnSync(process.execPath, cliArgs, { stdio: 'inherit' });
    if (result.status !== 0) { console.error(`导出失败（退出码 ${result.status}）`); process.exitCode = result.status || 1; return; }
    console.log(`\n导出完成：${outputPath}`);
  } finally {
    rl.close();
  }
}

main().catch((error) => { console.error(`导出向导错误: ${error.message}`); process.exitCode = 1; });
