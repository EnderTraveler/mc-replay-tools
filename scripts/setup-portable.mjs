#!/usr/bin/env node
/**
 * One-click installer for a self-contained Minecraft 26.2 + Fabric 0.19.3
 * portable Flashback export bundle.
 *
 * Downloads:
 *   - MC 26.2 version JSON / client / libraries / assets from BMCLAPI and
 *     the BMCLAPI-compatible domestic mirror bsmirror.hkmc.online
 *   - Fabric 0.19.3 profile from BMCLAPI fabric-meta
 *   - Java 25 runtime (java-runtime-epsilon) from Mojang's runtime manifest
 *   - The 6 mods required by the tested Flashback export setup (Modrinth + GitHub)
 *   - Optional default options.txt + Flashback config
 * and writes portable relative-path launch scripts into the version directory.
 *
 * Run:  node scripts/setup-portable.mjs [--target-dir <dir>] [--no-java]
 * Or double-click setup-portable.cmd in the repo root.
 */

import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync, copyFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(HERE);
const DEFAULT_TARGET = process.env.MC_REPLAY_PORTABLE_DIR || resolve(REPO_ROOT, '..', 'mc-replay-portable');
const UA = 'mc-replay-tools-portable-installer/1.0 (BMCLAPI mirror client)';
const MC_VERSION = '26.2';
const FABRIC_LOADER = '0.19.3';
const VERSION_ID = '26.2-Fabric_0.19.3';
const BMCL = 'https://bmclapi.bangbang93.com';
const BMCL2 = 'https://bmclapi2.bangbang93.com';
const BSM = 'https://bsmirror.hkmc.online';
const BSM2 = 'https://mirror.hkmc.online';

// Official Mojang downloads are small files in a batch; a fresh connection per
// request avoids a rare stale keep-alive socket hanging a large object download.
const secureAgent = new https.Agent({ keepAlive: false, maxSockets: 64 });
const insecureAgent = new https.Agent({ keepAlive: true, maxSockets: 64, rejectUnauthorized: false });
const curlAvailable = spawnSync('curl.exe', ['--version'], { stdio: 'ignore' }).status === 0;

function usage() {
  console.log(`Usage: node scripts/setup-portable.mjs [options]

  --target-dir <dir>   Where to create the bundle (default: ${DEFAULT_TARGET})
  --no-java            Do not download the bundled Java 25 runtime
                       (you must then pass --java to the wizard/launch script)
  --help

The download is resumable: existing files with matching SHA1 are skipped.
Downloads use BMCLAPI (bangbang93 mirrors) and MC Light Speed Mirror (bsmirror.hkmc.online).
`);
}

function parseOptions(argv) {
  const opts = { targetDir: DEFAULT_TARGET, java: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      i += 1;
      return argv[i];
    };
    if (arg === '--help' || arg === '-h') { usage(); process.exit(0); }
    else if (arg === '--target-dir') opts.targetDir = resolve(value());
    else if (arg === '--no-java') opts.java = false;
    else throw new Error(`unknown option: ${arg} (use --help)`);
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uaHeaders = { 'User-Agent': UA, 'Accept-Encoding': 'identity' };

function requestOnce(url, { insecure = false, timeoutMs = 120000, headers = {} } = {}) {
  return new Promise((resolveReq, rejectReq) => {
    let target;
    try { target = new URL(url); } catch (e) { rejectReq(e); return; }
    const mod = target.protocol === 'https:' ? https : http;
    const options = { method: 'GET', headers: { ...uaHeaders, ...headers } };
    if (target.protocol === 'https:') options.agent = insecure ? insecureAgent : secureAgent;
    const req = mod.request(target, options, (res) => resolveReq({ req, res }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`request timeout after ${Math.round(timeoutMs / 1000)}s`)));
    req.on('error', rejectReq);
    req.end();
  });
}

async function openStream(url, { insecure = false, timeoutMs = 120000, redirects = 8, headers = {} } = {}) {
  let current = url;
  for (let i = 0; i <= redirects; i += 1) {
    const { res } = await requestOnce(current, { insecure, timeoutMs, headers });
    const status = res.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const loc = res.headers.location;
      res.resume();
      if (!loc) throw new Error(`HTTP ${status} redirect without Location`);
      current = new URL(loc, current).toString();
      continue;
    }
    if (status !== 200 && status !== 206) {
      res.resume();
      throw new Error(`HTTP ${status} for ${current.slice(0, 180)}`);
    }
    return { res, url: current };
  }
  throw new Error('too many redirects');
}

async function fetchJson(candidates, label) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (const c of candidates) {
      try {
        const { res } = await openStream(c.url, { insecure: !!c.insecure, timeoutMs: 60000 });
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (error) {
        lastError = error;
      }
    }
    await sleep(400);
  }
  throw new Error(`${label}: could not download metadata (${lastError?.message || lastError})`);
}

function hashFileSync(path, algorithms) {
  const hashes = Object.fromEntries(algorithms.map((a) => [a, createHash(a)]));
  const data = readFileSync(path);
  for (const h of Object.values(hashes)) h.update(data);
  return Object.fromEntries(Object.entries(hashes).map(([k, h]) => [k, h.digest('hex')]));
}

async function isValidExisting(dest, expected) {
  if (!expected || (!expected.sha1 && !expected.sha256 && expected.size === undefined)) return false;
  if (!existsSync(dest)) return false;
  let st;
  try { st = statSync(dest); } catch { return false; }
  if (expected.size !== undefined && st.size !== expected.size) return false;
  if (!expected.sha1 && !expected.sha256) return true;
  const algos = [];
  if (expected.sha1) algos.push('sha1');
  if (expected.sha256) algos.push('sha256');
  const hashes = Object.fromEntries(algos.map((a) => [a, createHash(a)]));
  try {
    for await (const chunk of createReadStream(dest)) {
      for (const h of Object.values(hashes)) h.update(chunk);
    }
  } catch { return false; }
  for (const a of algos) {
    if (hashes[a].digest('hex') !== expected[a].toLowerCase()) return false;
  }
  return true;
}

async function readStreamToBuffer(res, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    let timer = null;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { res.destroy(); } catch {}
      reject(error);
    };
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => fail(new Error(`range stalled for ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    };
    arm();
    res.on('data', (chunk) => { arm(); chunks.push(chunk); });
    res.on('end', () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    res.on('error', fail);
    res.on('aborted', () => fail(new Error('range response aborted')));
  });
}

// Large Modrinth files are throttled per connection in this network; fetch
// 1 MiB ranges over parallel connections and assemble them into one file.
async function downloadViaRanges(url, dest, part, { expected, insecure = false, timeoutMs = 90000 } = {}) {
  if (!expected.size) throw new Error('ranged download needs expected size');
  const chunkSize = 1024 * 1024;
  const total = expected.size;
  const count = Math.ceil(total / chunkSize);
  const fd = openSync(part, 'w');
  let completed = 0;
  let cursor = 0;
  const started = Date.now();
  try {
    async function worker() {
      for (;;) {
        const i = cursor;
        cursor += 1;
        if (i >= count) return;
        const start = i * chunkSize;
        const end = Math.min(total - 1, start + chunkSize - 1);
        let lastError;
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          try {
            const { res } = await openStream(url, {
              insecure, timeoutMs, headers: { Range: `bytes=${start}-${end}`, Connection: 'close' },
            });
            if (res.statusCode !== 206) {
              res.resume();
              throw new Error(`server does not support ranges (HTTP ${res.statusCode})`);
            }
            const buf = await readStreamToBuffer(res, timeoutMs);
            if (buf.length !== end - start + 1) throw new Error(`range ${i} length ${buf.length} != ${end - start + 1}`);
            // Synchronous write to an absolute offset is safe here (single JS thread).
            writeSync(fd, buf, 0, buf.length, start);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            await sleep(500 * attempt);
          }
        }
        if (lastError) throw lastError;
        completed += 1;
        if (completed % 25 === 0 || completed === count) {
          console.log(`  [ranged] ${completed}/${count} chunks (${Math.round((Date.now() - started) / 1000)}s)`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(32, count) }, worker));
  } finally {
    closeSync(fd);
  }
  const st = statSync(part);
  if (st.size !== expected.size) throw new Error(`ranged size mismatch: ${st.size} != ${expected.size}`);
  for (const alg of ['sha1', 'sha256']) {
    if (!expected[alg]) continue;
    const actual = hashFileSync(part, [alg])[alg];
    if (actual !== expected[alg].toLowerCase()) throw new Error(`${alg} mismatch: got ${actual}, expected ${expected[alg]}`);
  }
  renameSync(part, dest);
}

async function downloadUrlToFile(url, dest, { expected = {}, insecure = false, timeoutMs = 180000, useCurl = false } = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  rmSync(part, { force: true });

  if ((expected.size ?? 0) > 50 * 1024 * 1024 && /(^|\.)cdn\.modrinth\.com$/.test(new URL(url).hostname)) {
    try {
      await downloadViaRanges(url, dest, part, { expected, insecure, timeoutMs: 90000 });
      return;
    } catch (error) {
      console.log(`  ranged download failed: ${error.message}; falling back to single connection`);
      rmSync(part, { force: true });
      // Fall through to the regular single-connection path (curl or Node).
    }
  }

  const useCurlNow = curlAvailable && (useCurl || (expected.size ?? 0) > 25 * 1024 * 1024);
  if (useCurlNow) {
    try {
      await new Promise((resolveCurl, rejectCurl) => {
        const args = ['-L', '--fail', '--silent', '--show-error', '--connect-timeout', '15',
          '--max-time', String(Math.max(60, Math.ceil(timeoutMs / 1000))), '-A', UA, '-o', part, url];
        if (insecure) args.splice(0, 0, '-k');
        const child = spawn('curl.exe', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d.toString(); });
        child.on('error', rejectCurl);
        child.on('close', (code) => {
          if (code === 0) resolveCurl();
          else rejectCurl(new Error(`curl exit ${code}: ${stderr.trim().slice(0, 200)}`));
        });
      });
      const st = statSync(part);
      if (expected.size !== undefined && st.size !== expected.size) throw new Error(`size mismatch: got ${st.size}, expected ${expected.size}`);
      for (const alg of ['sha1', 'sha256']) {
        if (!expected[alg]) continue;
        const actual = hashFileSync(part, [alg])[alg];
        if (actual !== expected[alg].toLowerCase()) throw new Error(`${alg} mismatch: got ${actual}, expected ${expected[alg]}`);
      }
      renameSync(part, dest);
      return;
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }
  }

  let res;
  try {
    ({ res } = await openStream(url, { insecure, timeoutMs }));
  } catch (error) {
    throw new Error(`${error.message}`);
  }
  const algorithms = [];
  if (expected.sha1) algorithms.push('sha1');
  if (expected.sha256) algorithms.push('sha256');
  const hashers = Object.fromEntries(algorithms.map((a) => [a, createHash(a)]));
  let got = 0;
  await new Promise((resolve, reject) => {
    const out = createWriteStream(part);
    let settled = false;
    let stallTimer = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (stallTimer) clearTimeout(stallTimer);
      try { out.destroy(); } catch {}
      try { res.destroy(); } catch {}
      reject(err);
    };
    const armWatchdog = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => fail(new Error(`download stalled for ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    };
    armWatchdog();
    res.on('data', (chunk) => {
      armWatchdog();
      got += chunk.length;
      for (const h of Object.values(hashers)) h.update(chunk);
      if (!out.write(chunk)) res.pause();
    });
    res.on('end', () => out.end());
    res.on('error', fail);
    res.on('aborted', () => fail(new Error('response aborted')));
    out.on('drain', () => res.resume());
    out.on('error', fail);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      if (stallTimer) clearTimeout(stallTimer);
      resolve();
    });
  }).catch((err) => {
    rmSync(part, { force: true });
    throw err;
  });

  if (expected.size !== undefined && got !== expected.size) {
    rmSync(part, { force: true });
    throw new Error(`size mismatch: got ${got}, expected ${expected.size}`);
  }
  for (const a of algorithms) {
    const actual = hashers[a].digest('hex');
    if (actual !== expected[a].toLowerCase()) {
      rmSync(part, { force: true });
      throw new Error(`${a} mismatch: got ${actual}, expected ${expected[a]}`);
    }
  }
  renameSync(part, dest);
}

/**
 * Download one file with multiple mirror candidates and verification.
 * items: { dest, expected, candidates: [{label,url,insecure}] }
 */
async function downloadItem(item) {
  if (await isValidExisting(item.dest, item.expected)) return { source: 'existing' };
  let lastError;
  for (const c of item.candidates) {
    try {
      await downloadUrlToFile(c.url, item.dest, {
        expected: item.expected, insecure: !!c.insecure,
        timeoutMs: c.timeoutMs || item.timeoutMs || 180000, useCurl: !!c.useCurl,
      });
      return { source: c.label };
    } catch (error) {
      lastError = `${c.label}: ${error.message}`;
    }
  }
  throw new Error(`${item.label || item.dest}: ${lastError || 'all candidates failed'}`);
}

async function downloadBatch(name, items, concurrency = 16) {
  let done = 0;
  let failed = [];
  const started = Date.now();
  let cursor = 0;
  async function worker() {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index];
      try {
        await downloadItem(item);
      } catch (error) {
        failed.push({ item, error: error.message });
      }
      done += 1;
      if (done % 250 === 0 || done === items.length) {
        console.log(`  [${name}] ${done}/${items.length} (${Math.round((Date.now() - started) / 1000)}s, failed ${failed.length})`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(items.length, 1)) }, worker));
  if (failed.length) {
    console.log(`  [${name}] retrying ${failed.length} failed item(s)...`);
    await sleep(1200);
    const retry = failed;
    failed = [];
    for (const f of retry) {
      try { await downloadItem(f.item); } catch (error) { failed.push({ item: f.item, error: error.message }); }
    }
    if (failed.length) {
      for (const f of failed.slice(0, 10)) console.error(`  FAIL ${f.item.label || f.item.dest}: ${f.error}`);
      throw new Error(`${name}: ${failed.length} download(s) failed`);
    }
  }
}

function artifactPath(lib) {
  const art = lib.downloads?.artifact;
  if (art) return art.path;
  const parts = lib.name.split(':');
  const [group, name, version] = parts;
  const classifier = parts.length > 3 ? `-${parts[3]}` : '';
  return `${group.replaceAll('.', '/')}/${name}/${version}/${name}-${version}${classifier}.jar`;
}

function rulesAllowWindows(lib) {
  const rules = lib.rules;
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    const osInfo = rule.os ?? {};
    if (osInfo.name && osInfo.name !== 'windows') continue;
    if (osInfo.arch && !['x86_64', 'amd64', 'x64'].includes(osInfo.arch)) continue;
    if (osInfo.versionRange) continue;
    allowed = rule.action === 'allow';
  }
  return allowed;
}

function modrinthUrl(project, version, file) {
  return `https://cdn.modrinth.com/data/${project}/versions/${version}/${encodeURIComponent(file)}`;
}

// The 6 active mods needed to open/export the tested replay. SHA1s were taken
// from the artifacts actually used in the tested bundle.
const MODS = [
  {
    label: 'Flashback 0.43.4',
    filename: 'Flashback-0.43.4-for-MC26.2.jar',
    size: 202237995,
    url: modrinthUrl('4das1Fjq', 'h6FH7iAC', 'Flashback-0.43.4-for-MC26.2.jar'),
    sha1: '80caee8ebf6ec7c2d05ba039311d7538dce274f2',
  },
  {
    label: 'FlashbackMCP 1.0.0+mc26.2',
    filename: 'flashback-mcp-1.0.0+mc26.2.jar',
    size: 93843,
    url: 'https://github.com/Jepez00/FlashbackMCP/releases/download/v1.0.0/flashback-mcp-1.0.0%2Bmc26.2.jar',
    sha1: '1bfde35d225b6af3f95450a638fedb417722fab6',
  },
  {
    label: 'Fabric API 0.161.0+26.2',
    filename: 'fabric-api-0.161.0+26.2.jar',
    size: 2566123,
    url: modrinthUrl('P7dR8mSH', 'ewUK83HI', 'fabric-api-0.161.0+26.2.jar'),
    sha1: '332da34ebb72171e603a0c538de17f4c54ea9e29',
  },
  {
    label: 'Chest Tracker (Unofficial port) 2.8.3+26.2 (whereisit registry)',
    filename: '[箱子追踪非官方移植版] chesttracker-2.8.3+26.2.jar',
    size: 3454532,
    url: modrinthUrl('VC2NohMN', 'cwtdCpdg', 'chesttracker-2.8.3+26.2.jar'),
    sha1: '94adeed0eb5d833c13770c9bfba65f9b5a1d8379',
  },
  {
    label: 'YetAnotherConfigLib 3.9.6+26.2 (chesttracker dependency)',
    filename: 'yet_another_config_lib_v3-3.9.6+26.2-fabric.jar',
    size: 1121529,
    url: modrinthUrl('1eAoo2KR', 'cnfPzuFU', 'yet_another_config_lib_v3-3.9.6+26.2-fabric.jar'),
    sha1: '40887775504751acd752545e6370a76ca3b5bda9',
  },
  {
    label: 'Nuit 1.0.0-beta.4+mc26.2 (nuit registry)',
    filename: 'nuit-fabric-1.0.0-beta.4+mc26.2.jar',
    size: 752636,
    url: modrinthUrl('YBz7DOs8', 'klz1JNMR', 'nuit-fabric-1.0.0-beta.4+mc26.2.jar'),
    sha1: '860bfae61920eabc5e8e7745d2b12fc8bec446fa',
  },
];

function makeLaunchPs1(classpath) {
  const lines = [];
  lines.push('param(');
  lines.push("  [Parameter(Position = 0)]");
  lines.push("  [string]$Java = '',");
  lines.push("  [string]$McHome = '',");
  lines.push("  [string]$Username = 'test',");
  lines.push("  [string]$Uuid = '00000FFFFFFFFFFFFFFFFFFFFFFE52DC',");
  lines.push("  [string]$AccessToken = '00000FFFFFFFFFFFFFFFFFFFFFFE52DC',");
  lines.push('  [int]$Width = 854,');
  lines.push('  [int]$Height = 480');
  lines.push(')');
  lines.push('');
  lines.push('# Self-locating offline Minecraft launcher for the portable MC 26.2 + Fabric bundle.');
  lines.push('# No machine-specific absolute paths: version dir is $PSScriptRoot, .minecraft is two');
  lines.push('# levels up, and Java defaults to the bundled runtime. Override Java with the first');
  lines.push('# positional argument / -Java / MC_REPLAY_JAVA.');
  lines.push('');
  lines.push("$ErrorActionPreference = 'Stop'");
  lines.push('$GameDir = $PSScriptRoot');
  lines.push("if (-not $McHome) { $McHome = [System.IO.Path]::GetFullPath((Join-Path $GameDir '..\\..')) }");
  lines.push('$McHome = [System.IO.Path]::GetFullPath($McHome)');
  lines.push('');
  lines.push("if (-not (Test-Path -LiteralPath (Join-Path $McHome 'assets'))) {");
  lines.push('  Write-Error "assets folder not found under McHome: $McHome"');
  lines.push('  exit 2');
  lines.push('}');
  lines.push('');
  lines.push('if (-not $Java) {');
  lines.push('  if ($env:MC_REPLAY_JAVA) { $Java = $env:MC_REPLAY_JAVA }');
  lines.push('  else {');
  lines.push('    $candidates = @(');
  lines.push("      [System.IO.Path]::GetFullPath((Join-Path $GameDir '..\\..\\..\\runtime\\java-runtime-epsilon\\bin\\java.exe')),");
  lines.push("      [System.IO.Path]::GetFullPath((Join-Path $McHome 'runtime\\java-runtime-epsilon\\bin\\java.exe'))");
  lines.push('    )');
  lines.push("    if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA '.minecraft\\runtime\\java-runtime-epsilon\\bin\\java.exe') }");
  lines.push('    foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { $Java = $c; break } }');
  lines.push('  }');
  lines.push('}');
  lines.push('if (-not $Java -or -not (Test-Path -LiteralPath $Java)) {');
  lines.push('  Write-Error "Java executable not found. Pass it as the first argument (or -Java / MC_REPLAY_JAVA), e.g. launch-offline.cmd <path-to-java.exe>"');
  lines.push('  exit 2');
  lines.push('}');
  lines.push('$Java = [System.IO.Path]::GetFullPath($Java)');
  lines.push('');
  lines.push(`$natives = Join-Path $GameDir '${VERSION_ID}-natives'`);
  lines.push("$nativesSlash = $natives.Replace('\\', '/')");
  lines.push('$classpathItems = @(');
  for (const item of classpath) lines.push(`  '${item.replaceAll("'", "''")}'`);
  lines.push(')');
  lines.push("$classpath = ($classpathItems | ForEach-Object { Join-Path $McHome ($_ -replace '/', '\\') }) -join ';'");
  lines.push('');
  lines.push('Set-Location -LiteralPath $GameDir');
  lines.push('');
  lines.push('$javaArgs = @(');
  lines.push("  '-XX:HeapDumpPath=MojangTricksIntelDriversForPerformance_javaw.exe_minecraft.exe.heapdump',");
  lines.push("  '--sun-misc-unsafe-memory-access=allow',");
  lines.push("  '--enable-native-access=ALL-UNNAMED',");
  lines.push('  "-Djava.library.path=$nativesSlash/java",');
  lines.push('  "-Djna.tmpdir=$nativesSlash/jna",');
  lines.push('  "-Dorg.lwjgl.system.SharedLibraryExtractPath=$nativesSlash/lwjgl",');
  lines.push('  "-Dio.netty.native.workdir=$nativesSlash/netty",');
  lines.push("  '-Dminecraft.launcher.brand=PCL',");
  lines.push("  '-Dminecraft.launcher.version=408',");
  lines.push("  '-DFabricMcEmu= net.minecraft.client.main.Main ',");
  lines.push("  '-cp', $classpath,");
  lines.push("  'net.fabricmc.loader.impl.launch.knot.KnotClient',");
  lines.push("  '--username', $Username,");
  lines.push(`  '--version', '${VERSION_ID}',`);
  lines.push("  '--gameDir', $GameDir,");
  lines.push("  '--assetsDir', (Join-Path $McHome 'assets'),");
  lines.push("  '--assetIndex', '32',");
  lines.push("  '--uuid', $Uuid,");
  lines.push("  '--accessToken', $AccessToken,");
  lines.push("  '--clientId', '${clientid}',");
  lines.push("  '--xuid', '${auth_xuid}',");
  lines.push("  '--versionType', 'PCL',");
  lines.push("  '--width', [string]$Width,");
  lines.push("  '--height', [string]$Height");
  lines.push(')');
  lines.push('');
  lines.push('& $Java @javaArgs');
  lines.push('exit $LASTEXITCODE');
  return lines.join('\r\n') + '\r\n';
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  const target = opts.targetDir;
  const mcHome = join(target, '.minecraft');
  const versionDir = join(mcHome, 'versions', VERSION_ID);
  const setupDir = join(target, '.setup');
  const exportsDir = join(target, 'exports');
  for (const d of [
    target, mcHome, versionDir, join(mcHome, 'libraries'), join(mcHome, 'assets', 'indexes'),
    join(mcHome, 'assets', 'objects'), join(versionDir, 'mods'), join(versionDir, 'config', 'flashback'),
    join(versionDir, 'flashback', 'replays'), join(versionDir, 'flashback', 'editor_states'),
    join(versionDir, `${VERSION_ID}-natives`), setupDir, exportsDir,
  ]) mkdirSync(d, { recursive: true });

  console.log('MC Replay Portable Installer');
  console.log(`  Target: ${target}`);
  console.log('  Sources: BMCLAPI (bmclapi.bangbang93.com / bmclapi2.bangbang93.com), MC Light Speed Mirror');
  console.log('           (bsmirror.hkmc.online + mirror.hkmc.online), Modrinth CDN, GitHub release, Mojang Java runtime');
  console.log('');

  // ---- metadata ---------------------------------------------------------
  console.log('== metadata ==');
  const manifest = await fetchJson([
    { url: `${BMCL}/mc/game/version_manifest_v2.json` },
    { url: `${BMCL2}/mc/game/version_manifest_v2.json` },
    { url: 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json' },
  ], 'version manifest');
  const manifestEntry = manifest.versions.find((v) => v.id === MC_VERSION);
  if (!manifestEntry) throw new Error(`MC ${MC_VERSION} not found in version manifest`);
  writeFileSync(join(setupDir, 'version_manifest_v2.json'), JSON.stringify(manifest));

  const versionCandidates = [
    { url: manifestEntry.url.replace('https://piston-meta.mojang.com', BMCL) },
    { url: manifestEntry.url.replace('https://piston-meta.mojang.com', BMCL2) },
    { url: manifestEntry.url },
  ];
  const versionJsonPath = join(setupDir, '26.2.json');
  await downloadItem({
    label: `MC ${MC_VERSION} version JSON`, dest: versionJsonPath,
    expected: { sha1: manifestEntry.sha1 }, candidates: versionCandidates,
  });
  const vanilla = JSON.parse(readFileSync(versionJsonPath, 'utf8'));
  if (vanilla.id !== MC_VERSION) throw new Error(`unexpected version JSON id: ${vanilla.id}`);
  console.log(`  MC ${MC_VERSION} version JSON sha1 OK (${vanilla.libraries.length} vanilla libraries)`);

  const fabric = await fetchJson([
    { url: `${BMCL}/fabric-meta/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/profile/json` },
    { url: `${BMCL2}/fabric-meta/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/profile/json` },
    { url: `https://meta.fabricmc.net/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/profile/json` },
  ], 'Fabric profile');
  if (fabric.id !== `fabric-loader-${FABRIC_LOADER}-${MC_VERSION}` || fabric.inheritsFrom !== MC_VERSION) {
    throw new Error(`unexpected Fabric profile: ${fabric.id} / inheritsFrom ${fabric.inheritsFrom}`);
  }
  writeFileSync(join(setupDir, 'fabric-profile.json'), JSON.stringify(fabric, null, 1));
  console.log(`  Fabric ${FABRIC_LOADER} profile OK (${fabric.libraries.length} loader libraries)`);

  const indexUrlCandidates = [
    { url: vanilla.assetIndex.url.replace('https://piston-meta.mojang.com', BMCL) },
    { url: vanilla.assetIndex.url.replace('https://piston-meta.mojang.com', BMCL2) },
    { url: vanilla.assetIndex.url },
  ];
  const indexPath = join(mcHome, 'assets', 'indexes', '32.json');
  await downloadItem({
    label: 'asset index 32', dest: indexPath,
    expected: { sha1: vanilla.assetIndex.sha1, size: vanilla.assetIndex.size }, candidates: indexUrlCandidates,
  });
  const assetIndex = JSON.parse(readFileSync(indexPath, 'utf8'));
  const assetEntries = Object.entries(assetIndex.objects).map(([name, v]) => ({ name, hash: v.hash, size: v.size }));
  console.log(`  asset index 32 OK: ${assetEntries.length} objects, ${(assetEntries.reduce((a, v) => a + v.size, 0) / 1048576).toFixed(1)} MiB`);

  // ---- merged version profile + classpath -------------------------------
  console.log('== merged version profile ==');
  const merged = structuredClone(vanilla);
  merged.id = VERSION_ID;
  merged.mainClass = fabric.mainClass;
  merged.clientVersion = vanilla.id;
  merged.arguments.jvm = [...(merged.arguments.jvm ?? []), ...(fabric.arguments?.jvm ?? [])];
  // Keep Fabric's Maven-style libraries appended as-is; vanilla artifacts stay untouched.
  merged.libraries = [...vanilla.libraries, ...fabric.libraries];
  const mergedPath = join(versionDir, `${VERSION_ID}.json`);
  writeFileSync(mergedPath, JSON.stringify(merged, null, 1));

  const knownSha1 = {
    'net.fabricmc:fabric-loader:0.19.3': '354dfaa02d0552e11867f85dff7cdbfaf813ba3e',
  };
  const libraryPlan = merged.libraries.map((lib) => {
    const art = lib.downloads?.artifact;
    const path = artifactPath(lib);
    const sha1 = art?.sha1 || lib.sha1 || knownSha1[lib.name] || '';
    const size = art?.size ?? lib.size;
    return {
      name: lib.name, path, sha1, size, kind: 'library', label: `library ${lib.name}`,
      dest: join(mcHome, 'libraries', path),
      candidates: [
        { label: 'bsmirror', url: `${BSM}/maven/${path}`, insecure: true },
        { label: 'bmclapi2', url: `${BMCL2}/maven/${path}`, insecure: true },
        { label: 'official', url: `https://libraries.minecraft.net/${path}` },
      ],
    };
  });
  const winLibs = merged.libraries.filter(rulesAllowWindows).map((lib) => `libraries/${artifactPath(lib)}`);
  const classpath = [...winLibs, `versions/${VERSION_ID}/${VERSION_ID}.jar`];
  if (classpath.length !== 96) console.log(`  note: Windows classpath has ${classpath.length} entries (expected 96 for this build)`);
  console.log(`  merged profile: ${merged.libraries.length} libraries, ${winLibs.length} Windows classpath libs + client`);

  // ---- client, libraries, assets ---------------------------------------
  console.log('== downloads: client + libraries ==');
  const clientSha1 = vanilla.downloads.client.sha1;
  const clientItem = {
    label: 'client jar', dest: join(versionDir, `${VERSION_ID}.jar`),
    expected: { sha1: clientSha1, size: vanilla.downloads.client.size },
    candidates: [
      { label: 'bmclapi2', url: `${BMCL2}/v1/objects/${clientSha1}/client.jar`, insecure: true, useCurl: true },
      { label: 'bmclapi', url: `${BMCL}/v1/objects/${clientSha1}/client.jar`, insecure: true, useCurl: true },
      { label: 'mojang', url: vanilla.downloads.client.url, useCurl: true },
    ],
  };
  await downloadBatch('client', [clientItem], 1);
  await downloadBatch('libraries', libraryPlan, 8);

  console.log('== downloads: assets ==');
  const assetPlan = assetEntries.map((a) => ({
    ...a,
    dest: join(mcHome, 'assets', 'objects', a.hash.slice(0, 2), a.hash),
    label: `asset ${a.name}`,
    candidates: [
      { label: 'bsmirror', url: `${BSM}/assets/${a.hash.slice(0, 2)}/${a.hash}`, insecure: true },
      { label: 'mirror2', url: `${BSM2}/assets/${a.hash.slice(0, 2)}/${a.hash}`, insecure: true },
      { label: 'bmclapi2', url: `${BMCL2}/assets/${a.hash.slice(0, 2)}/${a.hash}`, insecure: true },
      { label: 'mojang', url: `https://resources.download.minecraft.net/${a.hash.slice(0, 2)}/${a.hash}` },
    ],
  }));
  await downloadBatch('assets', assetPlan, 32);

  // ---- Java runtime -----------------------------------------------------
  let javaManifest = null;
  let javaRuntimeVersion = 'skipped';
  if (opts.java) {
    console.log('== downloads: Java 25 runtime (java-runtime-epsilon) ==');
    const javaAll = await fetchJson([
      { url: `${BMCL}/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json` },
      { url: `${BMCL2}/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json` },
      { url: 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json' },
    ], 'Java runtime list');
    const runtimeEntry = javaAll['windows-x64']?.['java-runtime-epsilon']?.[0];
    if (!runtimeEntry) throw new Error('java-runtime-epsilon not found in Mojang runtime list');
    javaRuntimeVersion = runtimeEntry.version?.name || 'java-runtime-epsilon';
    const manifestUrl = runtimeEntry.manifest.url;
    javaManifest = await fetchJson([
      { url: manifestUrl.replace('https://piston-meta.mojang.com', BMCL) },
      { url: manifestUrl.replace('https://piston-meta.mojang.com', BMCL2) },
      { url: manifestUrl },
    ], 'Java runtime manifest');
    writeFileSync(join(setupDir, 'java-runtime-manifest.json'), JSON.stringify(javaManifest));
    console.log(`  runtime version: ${runtimeEntry.version?.name || 'unknown'}`);
    const runtimeDir = join(target, 'runtime', 'java-runtime-epsilon');
    const runtimeItems = [];
    for (const [rel, entry] of Object.entries(javaManifest.files)) {
      const dest = join(runtimeDir, ...rel.split('/'));
      if (entry.type === 'directory') { mkdirSync(dest, { recursive: true }); continue; }
      if (entry.type !== 'file') continue;
      const raw = entry.downloads?.raw;
      if (!raw) continue;
      const fileName = rel.split('/').pop();
      runtimeItems.push({
        label: `Java runtime ${rel}`, dest,
        expected: { sha1: raw.sha1, size: raw.size },
        candidates: [
          { label: 'mojang', url: raw.url },
          { label: 'bmclapi2', url: `${BMCL2}/v1/objects/${raw.sha1}/${encodeURIComponent(fileName)}`, insecure: true },
        ],
      });
    }
    await downloadBatch('java runtime', runtimeItems, 16);
    if (!existsSync(join(runtimeDir, 'bin', 'java.exe'))) throw new Error('Java runtime install incomplete: bin/java.exe missing');
    console.log('  Java runtime ready');
  } else {
    console.log('== Java runtime skipped (--no-java) ==');
  }

  // ---- mods -------------------------------------------------------------
  console.log('== downloads: mods (6 minimal set) ==');
  const modPlan = MODS.map((m) => ({
    label: `mod ${m.label}`, dest: join(versionDir, 'mods', m.filename),
    expected: { sha1: m.sha1, size: m.size },
    candidates: [{ label: 'source', url: m.url, insecure: true, timeoutMs: 300000, useCurl: true }],
  }));
  await downloadBatch('mods', modPlan, 4);

  // ---- configs / launch scripts / metadata -----------------------------
  console.log('== config and launch scripts ==');
  const defaults = join(HERE, 'portable-defaults');
  const optionsDest = join(versionDir, 'options.txt');
  copyFileSync(join(defaults, 'options.txt'), optionsDest);
  const flashbackCfgPath = join(versionDir, 'config', 'flashback', 'flashback.json');
  copyFileSync(join(defaults, 'config', 'flashback', 'flashback.json'), flashbackCfgPath);
  copyFileSync(join(defaults, 'config', 'flashback', 'imgui.ini'), join(versionDir, 'config', 'flashback', 'imgui.ini'));
  const fbCfg = JSON.parse(readFileSync(flashbackCfgPath, 'utf8'));
  if (fbCfg.internalExport) fbCfg.internalExport.defaultExportPath = exportsDir;
  writeFileSync(flashbackCfgPath, JSON.stringify(fbCfg, null, 2));
  // FlashbackMCP defaults to disabled; enable its local bridge on first run.
  // (A 64-hex random token is generated per install; the mod writes bridge.json.)
  writeFileSync(join(versionDir, 'config', 'flashback-mcp.json'), JSON.stringify({
    port: 25599, enabled: true, token: randomBytes(32).toString('hex'),
  }, null, 2));
  // Force OpenGL backend (Vulkan + Sodium crashed export on the tested machine).
  const optText = readFileSync(optionsDest, 'utf8');
  if (!optText.includes('preferredGraphicsBackend:"opengl"')) {
    if (optText.includes('preferredGraphicsBackend:')) writeFileSync(optionsDest, optText.replace(/preferredGraphicsBackend:"[^"]*"/, 'preferredGraphicsBackend:"opengl"'));
    else writeFileSync(optionsDest, `${optText}\npreferredGraphicsBackend:"opengl"\n`);
  }

  writeFileSync(join(versionDir, 'launch-offline.ps1'), makeLaunchPs1(classpath));
  writeFileSync(join(versionDir, 'launch-offline.cmd'), '@echo off\r\nchcp 65001>nul\r\nsetlocal\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-offline.ps1" %*\r\nexit /b %ERRORLEVEL%\r\n');

  // Generic README with the real target path substituted.
  const readmeTemplate = readFileSync(join(defaults, 'README.template.md'), 'utf8');
  writeFileSync(join(target, 'README.md'), readmeTemplate.replaceAll('{{TARGET}}', target).replaceAll('{{VERSION_ID}}', VERSION_ID));

  const report = {
    generatedAt: new Date().toISOString(),
    target,
    version: VERSION_ID,
    vanillaManifestEntrySha1: manifestEntry.sha1,
    assetIndex: { id: vanilla.assetIndex.id, sha1: vanilla.assetIndex.sha1, objects: assetEntries.length, totalBytes: assetEntries.reduce((a, v) => a + v.size, 0) },
    libraries: libraryPlan.length,
    windowsClasspathEntries: classpath.length,
    mods: MODS.map((m) => m.filename),
    mcpBridge: { enabled: true, port: 25599, config: 'config/flashback-mcp.json' },
    javaRuntime: javaRuntimeVersion,
    sources: ['bmclapi.bangbang93.com', 'bmclapi2.bangbang93.com', 'bsmirror.hkmc.online', 'mirror.hkmc.online', 'cdn.modrinth.com', 'github.com', 'piston-meta.mojang.com', 'piston-data.mojang.com'],
  };
  writeFileSync(join(setupDir, 'install-report.json'), JSON.stringify(report, null, 1));
  writeFileSync(join(setupDir, 'classpath-win.json'), JSON.stringify(classpath, null, 1));

  console.log('');
  console.log('Install complete.');
  console.log(`  Version dir: ${versionDir}`);
  console.log(`  Launch:      ${join(versionDir, 'launch-offline.cmd')}`);
  console.log('  Add your replays (*.zip) to: ' + join(versionDir, 'flashback', 'replays'));
  console.log('');
  console.log('Agent / wizard usage:');
  console.log(`  node scripts/export-wizard.mjs --game-dir "${versionDir}"`);
  console.log('  (the wizard auto-detects launch-offline.cmd in that version dir)');
}

main().catch((error) => {
  console.error(`SETUP FAILED: ${error.stack || error.message || error}`);
  process.exitCode = 1;
});
