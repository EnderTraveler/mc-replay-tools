<div align="center">

# ⏱️ mc-replay-tools

**Let your AI agent inspect, edit and export Minecraft Flashback recordings**

Inspect, edit and export Minecraft Flashback files directly from your DeepSeek Harness agent —
including real MP4 rendering through FlashbackMCP.

[![format](https://img.shields.io/badge/format-Flashback-blue)]()
[![deps](https://img.shields.io/badge/dependencies-0-brightgreen)]()
[![java](https://img.shields.io/badge/Java-25_for_MP4_export-red)]()
[![game](https://img.shields.io/badge/game_client-required_for_MP4-yellow)]()
[![license](https://img.shields.io/badge/license-MIT-informational)]()

[中文](README.md) · **English**

</div>

---

## What is this

A DSH plugin whose main line is letting a conversational AI agent **edit Flashback files and export them as MP4**:

1. **Find and read Flashback recordings** — `mc_replay_find` scans launcher layouts such as
   PCL's `versions/<instance>/flashback/replays`; `mc_replay_inspect` / `mc_replay_chunk` break a recording
   down into per-chunk tick counts, snapshot sizes, action histograms and action-level details;
2. **Edit Flashback files** — `mc_replay_trim` trims on the timeline without quality loss,
   `mc_replay_splice` joins multiple ranges, `mc_replay_marker` manages markers and `mc_replay_camera`
   writes camera keyframes; results still open in Flashback;
3. **Export MP4** — `mc_replay_export` builds the export plan and safely writes the scene range;
   `scripts/export-wizard.mjs` / `scripts/export-mp4.mjs` call Flashback's in-game renderer through the
   FlashbackMCP bridge, produce the actual MP4 and wait for it to finish.

Plus a Web panel: drag-select a range on the timeline, preview the cut, export.

> **Why lossless?** Every Flashback chunk starts with a full world snapshot
> (level chunks + entities + configuration packets), so a chunk-boundary cut
> is an inherently safe cut point. Retained chunks are copied verbatim —
> no recompression, zero quality loss.

**Format scope**: Flashback (`.zip` / `.flashback`). Trimming, splicing, markers, camera keyframes and MP4 export are designed around Flashback; other recording formats are not currently supported.

## Quick start

### 1. Install the plugin

```powershell
git clone https://github.com/EnderTraveler/mc-replay-tools.git
dsh plugin add <clone directory> --profile <your profile>
# restart DSH
```

### 2. Prepare a Flashback environment

- **Existing Flashback setup**: make sure the instance has Flashback, Fabric API and FlashbackMCP, and that FlashbackMCP has been enabled once in-game (MCP menu). Put the `.zip` you want to edit somewhere accessible, then go to step 3.
- **Build a reproducible environment from scratch**: double-click `setup-portable.cmd` in the repo root, or run:

```powershell
node scripts/setup-portable.mjs --target-dir "D:\some\dir\mc-replay-portable"
```

It downloads Minecraft 26.2 + Fabric 0.19.3 + Flashback/FlashbackMCP and dependencies + Java 25, and writes default configs, an enabled `config\flashback-mcp.json` and `launch-offline.cmd`. Then put the recording `.zip` into
`<target>\.minecraft\versions\26.2-Fabric_0.19.3\flashback\replays\`.

### 3. Let the agent edit and export

Ask your agent:

> *"Find my latest Flashback recording, cut 10:00–20:00 out of that 150-minute one, preview it first, and if it looks right export it at 640×360@30 to exports/."*

The agent follows the embedded skill: `mc_replay_find` → `mc_replay_inspect` (tick-sum integrity check) → `mc_replay_trim` (preview with `execute:false`, then execute) → `mc_replay_export` to write the scene export range → `scripts/export-wizard.mjs` or `scripts/export-mp4.mjs` over the FlashbackMCP bridge to render the MP4, then verifies the output file exists.

You can also run the export wizard manually (it auto-detects the portable bundle's `launch-offline.cmd`):

```powershell
node scripts/export-wizard.mjs --game-dir "D:\some\dir\mc-replay-portable\.minecraft\versions\26.2-Fabric_0.19.3"
```

The wizard lists recordings and ranges, launches or connects to the game and exports the MP4. **The agent's endpoint is a playable MP4, not just a trim plan.**

## Agent tools

| Tool | Purpose |
|---|---|
| `mc_replay_find` | Scan the machine for Flashback recordings (newest first). Understands PCL-style per-instance folders |
| `mc_replay_inspect` | Parse one Flashback recording: container entries, metadata, per-chunk statistics |
| `mc_replay_chunk` | Drill into one chunk: action table, snapshot size, per-tick grouping, byte offsets |
| `mc_replay_trim` | Trim a Flashback file. Pass approximate ticks — boundaries snap to chunk starts automatically; `execute:false` previews the plan |
| `mc_replay_marker` | Marker CRUD. In-place edits keep a backup; every write is re-parsed before it lands |
| `mc_replay_splice` | Multi-segment splicing: cut out the middle / reorder ranges, markers remapped automatically |
| `mc_replay_camera` | Camera keyframe read/write in the editor state JSON: camera (position), camera_orbit (orbit), track_entity (follow), freeze. The game autosaves that file every 30s — writes are locked while it was touched within 35s; close the in-game editor first |
| `mc_replay_blocks` | Decode `level_chunk_cache` / `level_chunk_caches/` (all shards) chunk packets into per-chunk block histograms; picks the MC 26.1 / 26.2 / 26.3 state-id table from the replay protocol, unknown ids show as `unknown_state_N` |
| `mc_replay_events` | Extract events from Flashback replays (MC 26.1–26.3) with tick and seconds: `system_chat` (player chat lines, join/leave and death notices, command feedback), signed `player_chat` (sender + plain message), `player_info` ADD_PLAYER (`player_list_add`) and `player_remove` (`player_list_remove`); supports `fromTick` / `toTick` and `limit` / `offset`. Player-list events reflect the client's tab list, not a definite connection state |
| `mc_replay_export` | Build a Flashback video export plan from an editor state: scene, export tick range, duration/frame estimate, resolution/fps/container/codec from Flashback config, suggested output path and CAMERA keyframe counts; `execute:true` + `fromTick`/`toTick` safely writes the scene In/Out range (backup + re-parse verification). **It does not encode/render** — actual MP4 is produced by the bundled `scripts/export-mp4.mjs` / `export-wizard.mjs` via the FlashbackMCP bridge (see "MP4 export") |

**Embedded skill**: the plugin registers a `mc-replay` skill (an operating
manual) automatically. Once loaded, the agent follows the standard workflow
(find → inspect → drill → trim → export, always preview before executing), knows what
packet statistics can and cannot honestly tell, and respects the hard limits —
preventing it from inventing "kill narratives" out of packet sizes. No
separate installation; the skill ships with the plugin.

## Web panel

Settings → **MC Replay**:

- Flashback file list (auto-scanned)
- **Drag-select timeline**: box the range to keep, selected chunks highlight
- Live preview: chunks kept / minutes cut / estimated size
- Action distribution bars + per-chunk table + compression ratios
- Chat / system messages panel: on-demand `system_chat` decoding with "load more" (MC 26.1–26.3)

## Verification (real recordings, not synthetic samples)

| Test | Result |
|---|---|
| Flashback 0.50.0 / MC 26.3, 150.7-minute recording | all 31 chunks parsed |
| Integrity check | Σ(chunk next_tick) = 180,860 = `metadata.total_ticks`, exact |
| Trim ticks 12000–24000 | 141.7 MB → 23.0 MB (×0.16) in 395 ms; output re-parses to exactly 2 chunks / 12,000 ticks |
| Marker handling | in-range markers re-based onto the new timeline, out-of-range dropped — verified item by item |
| Full-range trim round-trip | ratio = 1.000 |
| Trimmed file opened in-game | MC 26.2 / Flashback 0.43.1: `acceptance-trim-26.2-0-6000.zip` loaded without error after accepting the registry-mismatch notice (tested 2026-12-17) |

## Format reference (reverse-engineered, free to use)

Read from the Flashback source and verified byte-by-byte against real recordings:

### Flashback `.zip` layout

```
metadata.json                  uuid / name / total_ticks / markers / chunks{...} / modVersions
c0.flashback … cN.flashback    one chunk per recording segment
icon.png                       thumbnail
level_chunk_cache              block cache for offline viewing
level_chunk_caches/<n>         split block caches
```

The `chunks` table maps each chunk name to `{duration, forcePlaySnapshot}`;
Σ(per-chunk `next_tick` counts) must equal `total_ticks` — the embedded
skill has the agent verify that equality after a full scan.

### Chunk binary (`com.moulberry.flashback.io.ReplayWriter`)

```
int32   magic 0xD780E884
varint  actionCount
actionCount × Identifier        (varint length + UTF-8)
int32   snapshotSize
snapshotSize bytes              snapshot section: initial world state
...     action stream: varint actionId, int32 byteLength, byteLength bytes
```

All integers **big-endian**; varints are LEB128. The action table is
self-describing — an unknown future action fails loudly instead of
misparsing. Actions observed in the wild: `next_tick`, `game_packet`,
`move_entities`, `level_chunk_cached`, `accurate_player_position_optional`,
`real_time_clock_optional`, `pov_changes_optional`.

### Design boundary: chunk-aligned editing for Flashback

Flashback chunks start with a full world snapshot, so chunk-aligned cuts are naturally lossless.
Trimming, splicing and marker remapping work on chunk boundaries; unsupported inputs fail explicitly
instead of producing a file the game cannot open.

## Architecture

```
index.js        Host side: 10 agent tools + REST API (/api/mc-replay/*)
client.js       Web panel: drag-select timeline / preview / export (React, no build step)
lib/zip.js      Hand-rolled ZIP reader/writer: on-demand entry reads (no whole-archive buffering), verbatim raw copies, CRC32
lib/flashback.js  chunk binary parser: magic / action table / snapshot / action cursor
lib/replay.js   Unified facade: format detection, Flashback analysis, caching
lib/trim.js     Trim engine: chunk-aligned plan + marker remapping + metadata rewrite
lib/markers.js  Marker CRUD: schema validation + backup + re-parse verification
lib/splice.js   Multi-segment splicing: chunk alignment + marker rebase + cache passthrough
lib/editor-state.js  Camera keyframe read/write (35s quiescence lock + backups)
lib/blocks.js   Block composition: decode chunk caches into per-chunk histograms
lib/nbt.js      Network NBT reader (unnamed root + all tag types, bounds-checked)
lib/events.js   Event extraction: system_chat / player_chat / player_info / player_remove
lib/export.js   Video export planning: Flashback config + editor-state export range + frame/output suggestion
lib/flashback-bridge.js  Local authenticated FlashbackMCP bridge client (status / open_replay / export_video)
lib/output.js   Output paths: `.zip` / `.flashback` default naming + source-overwrite guard
scripts/acceptance.mjs  Real-replay acceptance: temp outputs + tick-sum / source-hash invariants
scripts/export-mp4.mjs  Resident-render-daemon export CLI: start the game once, export MP4 repeatedly
scripts/export-wizard.mjs  Interactive wizard: pick Flashback recording + time range → auto-launch game → export
scripts/launch-pcl.ps1    Launches Minecraft through PCL UI automation (used by the wizard)
scripts/setup-portable.mjs  One-click portable Flashback environment (MC 26.2 + Fabric + Java 25 + 6 required mods)
scripts/portable-defaults/  Default options / Flashback / FlashbackMCP config and README template for the portable bundle
test/           `node --test` regression tests on synthetic replays (no external deps)
docs/COMPATIBILITY.md  Verified DSH / MC version compatibility matrix
```

Zero npm dependencies — only `node:fs` / `node:zlib` / `node:crypto`.

## Tests

```powershell
node --test
```

Synthetic Flashback fixtures cover parsing, ZIP writing / verbatim raw copies, trimming,
markers, splicing, cache discovery, editor-state scene writes with backup retention, and REST input validation.

Real-replay acceptance (writes only to a temp dir; source file is hashed before/after):

```powershell
node scripts/acceptance.mjs <replay> [<replay> ...] --report acceptance.json
```

See [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) for the matrix and measured results.

## MP4 export (FlashbackMCP bridge)

Encoding is performed by Flashback's in-game renderer. The plugin orchestrates it through the
authenticated local bridge of [FlashbackMCP](https://github.com/Jepez00/FlashbackMCP)
(`~/.flashback-mcp/bridge.json`). Prerequisites: Minecraft 26.2 Fabric + Flashback `>=0.43.3`
(`0.43.4` locally) + Fabric API + FlashbackMCP `1.0.0+mc26.2`; enable the MCP server once in-game
(the choice is remembered), and keep Minecraft in **windowed mode** (export does not work in fullscreen).

Start the game once and keep it running; every later export is just the CLI:

```powershell
node scripts/export-mp4.mjs --replay acceptance-trim-26.2-0-6000.zip `
  --output exports/out.mp4 --width 1920 --height 1080 --fps 60 --audio --no-gui --overwrite
node scripts/export-mp4.mjs --help
```

Without `--from-tick` / `--to-tick` the scene's `exportStartTicks..exportEndTicks` from the editor state is used.
`--no-wait` starts rendering and returns; by default the CLI polls `status` until completion and verifies the output file.
Measured: a 77.85 s 1920×1080@60fps H.264 + MP3 MP4 is ~196.9 MB.

### Interactive wizard (auto-launches the game)

Double-click `export-mp4.cmd` in the repo root, or run `node scripts/export-wizard.mjs`. The wizard lists every replay
in the instance (duration, size, CAMERA keyframes, stored export range) and lets you choose the replay by number and
enter the range as ticks (`1211`), `mm:ss`, `hh:mm:ss` or seconds (`30s`). It picks an output path under `exports/`
(asks before overwriting), and if the FlashbackMCP bridge isn't reachable it launches Minecraft through the installed
PCL-family launcher and waits for the bridge before opening the replay and starting the render. The range is
half-open `[start, end)` in ticks. Defaults: 1920×1080@60fps H.264 with audio and no HUD; override with
`--width/--height/--fps`, or use `--dry-run` to inspect the plan without launching.

**Auto-launch compatibility:** `PCL-Living-Fork-*.exe` (tested 1.6.2), `Plain Craft Launcher 2.exe` (official PCL, tested
2.13.1.1) and `PCL2_CE_Release_x64.exe` (PCL2 CE, tested 2.15.0.0). If several are installed the wizard prefers Living
Fork; otherwise it auto-detects a supported launcher next to `.minecraft`. Override explicitly with
`--pcl-path "D:\mc\Plain Craft Launcher 2.exe"` or `--pcl-path "D:\mc\PCL2_CE_Release_x64.exe"`.
The launcher must have the same instance selected as the wizard's `--game-dir` basename
(default `26.2-Fabric_0.19.3`); the instance needs Flashback + FlashbackMCP with MCP enabled.

**Launcher-exported launch script (any launcher):** if the launcher can export a launch script, pass the generated
`.bat` / `.cmd` instead of using PCL UI automation:

```powershell
node scripts/export-wizard.mjs --launch-script "C:\Users\you\Desktop\启动 26.2-Fabric_0.19.3.bat"
```

Tested with a PCL-exported script: it launched MC 26.2 and the bridge came up at `state=menu`. The current Desktop copy
uses offline username `test` with a dummy token (no real credential), so it is safe for local automation; its absolute
paths and Java runtime are still machine-specific, so other users must export their own from their launcher. These scripts usually
embed the account `accessToken` (a credential): do not share or commit them; export a fresh one if it expires.
The path can also be supplied through the `MC_REPLAY_LAUNCH_SCRIPT` environment variable.

**One-click portable installer:** double-click `setup-portable.cmd` in the repo root, or run
`node scripts/setup-portable.mjs [--target-dir <dir>] [--no-java]`. It downloads MC 26.2 + Fabric 0.19.3, 138 libraries,
5059 assets and Java 25 runtime from BMCLAPI / MC Light Speed Mirror, downloads the 6 required mods from Modrinth/GitHub,
writes the merged Fabric profile, default `options.txt`/Flashback config, an enabled `config/flashback-mcp.json`, and
relative-path `launch-offline.cmd`.
Default target is the sibling `..\mc-replay-portable`; downloads are resumable and SHA1-verified; `--no-java` skips the runtime.
Afterwards put replay `.zip` files into `<target>\.minecraft\versions\26.2-Fabric_0.19.3\flashback\replays\`.

**Self-contained portable bundle (built locally):** `D:\DSH\mc-replay-portable\` (about 1.28 GB, not tracked in git)
contains its own Java 25 runtime, `.minecraft` with Fabric 0.19.3, 138 libraries, 5059 assets (about 462 MB), mods/config
and sample replays. MC 26.2 metadata, client, libraries and assets were downloaded from BMCLAPI and the BMCLAPI-compatible
domestic mirror MC Light Speed Mirror (bsmirror.hkmc.online); client/libraries/assets SHA1 checks all pass. The version
directory has `launch-offline.cmd`, which resolves everything relatively (no machine-specific absolute paths) and can use
`--java` to override Java. The wizard auto-detects that script from `--game-dir`:

```powershell
node scripts/export-wizard.mjs --game-dir "D:\DSH\mc-replay-portable\.minecraft\versions\26.2-Fabric_0.19.3"
```

The bundle now enables only **6 mods** (Flashback, FlashbackMCP, Fabric API, chesttracker, YACL, nuit); the other 94
are in `disabled-mods\`. chesttracker + YACL provide the replay's `whereisit:criteria_supplier` registry and nuit provides
`nuit:skybox_type` — removing either fails with `Missing registry`. Essential (offline update prompt), the three Xaero
mods (replay-open registry error) and all other QoL/performance mods are disabled; `options.txt` uses the OpenGL backend.
The minimal 6-mod wizard auto-detection path was tested end to end (auto-launch → open replay → short MP4 export,
697,319 bytes). See `D:\DSH\mc-replay-portable\README.md` and `.setup\` for sources/checks/build scripts.

> Environment note: on this machine Minecraft 26.2's default Vulkan backend + Sodium crashed inside Flashback export
> (`Cannot wait on a fence for the current submit`). Setting `preferredGraphicsBackend:"opengl"` in `options.txt`
> fixed it (old config backed up as `options.txt.backup-20261217-vulkan`).

## Roadmap

- [x] Flashback action-level parsing + integrity check
- [x] Chunk-aligned lossless trimming (with marker remapping)
- [x] Web panel: drag-select timeline / preview / export
- [x] Marker CRUD (pre-write .agent-backup snapshot + post-write re-parse verification, in-place edit with rollback)
- [x] Drag-and-drop import of Flashback `.zip` into the panel (uri-list parsing yields real disk paths — no file copies)
- [x] Multi-segment splicing: cut out the middle / reorder ranges (chunks copied verbatim, global block-cache pool preserved, markers rebased; cross-replay merging needs the game stack and is not supported)
- [x] Camera keyframes (camera / camera_orbit / track_entity / freeze; other types pending source confirmation)
- [x] Chat and player-list events (`mc_replay_events`: MC 26.1–26.3 `system_chat` NBT, signed `player_chat`, `player_info` ADD_PLAYER and `player_remove`, with tick filter and paging)
- [ ] Live camera preview (FlashbackMCP bridge is installed and working; plugin-side screenshot integration pending)
- [x] MP4 export planning (`mc_replay_export`: export plan, reads Flashback config, safely writes scene export range)
- [x] Automatic MP4 encoding (`scripts/export-mp4.mjs` + FlashbackMCP bridge: keep the game open once, CLI renders and waits)
- [ ] Protocol-level parsing (chat, entity positions, etc.; needs per-version protocol tables)

## License

MIT
