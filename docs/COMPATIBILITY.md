# Compatibility matrix

## DeepSeek Harness

| DSH version | Status | Evidence |
|---|---|---|
| `0.4.0-rc.1` | ✅ installed and live-verified in the `desktop` profile | `plugin_manager set_bundle` on `@local/mc-replay-tools` applied; `list_plugins` shows `include:mc-replay-tools` active; all 10 `mc_replay_*` tools exposed to the agent; live `mc_replay_find`, `mc_replay_inspect` (fast) and `mc_replay_trim` preview calls succeeded; `settings.section` occupant `mc-replay-tools` active; `mc-replay` skill loaded; `node --test` 17/17 |
| `0.3.0-rc.3` | ✅ previously verified (before the 0.4 upgrade) | earlier `install_bundle` run: all 10 `mc_replay_*` tools registered; `settings.section` occupant `mc-replay-tools` active; skill `mc-replay` loaded; live find/inspect/chunk/trim/marker/splice/blocks/events/export calls succeeded on synthetic + real inputs |

`package.json` declares `engines.dsh: "^0.4.0-rc.1"` so DSH releases outside
that range (including the previously verified `0.3.0-rc.3`) are refused by the
loader instead of failing at runtime. No DSH 0.4 upgrade-guide item applies to
the plugin's uses of `ctx.tools.register`, `ctx.skills.register`, `ctx.webServer.register`,
`settings.section` or the `slots`/`locale` client services; the only required
change was the version requirement. CI runs the dependency-free test suite on
Node 20/22/24 (Linux + Windows); DSH itself is not started in CI.

## Minecraft / Flashback

| Recording | Protocol | inspect | trim | marker | splice | blocks | camera state |
|---|---|---|---|---|---|---|---|
| MC 26.3, 37 chunks / 202,161 ticks, 186.9 MB | 777 | ✅ | ✅ | ✅ | ✅ | ✅ 26.3 table | no editor state present |
| MC 26.2, 2 chunks / 8,274 ticks, 14.4 MB | 776 | ✅ | ✅ | ✅ | ✅ | ✅ 26.2 table | no editor state present |
| MC 26.2, 10 chunks / 57,295 ticks, 108.2 MB | 776 | ✅ (fast) | — | — | — | ✅ 26.2 table | — |
| MC 1.21.11, 1 chunk / 1,684 ticks, 2.5 MB | 774 | ✅ | ✅ | ✅ | ✅ | ❌ decoder supports 26.1+ only (explicit error) | ✅ read + write-on-copy |
| ReplayMod 1.21.1, 980,828 packets, 31.8 MB | 767 | ✅ full scan; last timestamp 5,691,148 = duration | — | — | — | — | — |

"✅" for trim/marker/splice/blocks means the acceptance run re-parsed the output
and verified tick sums / marker round-trip.

**In-game check (MC 26.2):** `acceptance-trim-26.2-0-6000.zip` (the 6,000-tick
trim of the 8,274-tick MC 26.2 recording) was opened in Minecraft 26.2 /
Flashback 0.43.1 in the local desktop instance. The client showed a registry
mismatch warning for `minecraft:sound_event` / `animated_mojang`; after choosing
"I know what I'm doing!" the replay loaded without error (reported by the user).
The trimmed metadata preserved `customNamespacesForRegistries` and all other
registry/version fields unchanged — the warning comes from the current instance
registry, not the trim. Splice outputs and the 26.3 trim remain re-parse verified
only; a visual check of duration/timeline was not separately recorded.

`mc_replay_events` decoding was additionally checked on real recordings:

| Recording | Result |
|---|---|
| MC 26.3, 187 MB / 37 chunks | 168 events: 163 chat (`system_chat`), 2 `player_list_add`, 3 `player_list_remove`; 0 malformed; 14 action-bar messages skipped; first lines `<Nero223333> 有木头吗`, `<EnderTraveler> 没木` |
| MC 26.2, 108 MB / 10 chunks | 156 events: 152 chat (`system_chat`), 3 `player_list_add`, 1 `player_list_remove`; 0 malformed; 1,428 action-bar messages skipped |

Scope: `system_chat`, signed `player_chat` (synthetic fixture covered; real
recordings contained none), `player_info` ADD_PLAYER and `player_remove`. A
player-list event is the client's tab-list view, not proof of real connection
state. Unknown translation keys fall back to `key[args]` text.

**Export planning (MC 26.2 / Flashback 0.43.4):** run on the user's real editor
state (`0c9a…json`, 2 CAMERA keyframes at ticks 1211 and 2768, export range
unset). Preview with `fromTick=1211,toTick=2768` reported 1557 ticks = 77.85 s,
~4,671 frames at 60 fps, 1920x1080 MP4/H264 (MP3 audio), config found, output
suggestion under the configured export directory. Preview left the editor-state
hash/mtime and the `-1..-1` export range unchanged. Actual MP4 rendering through
the FlashbackMCP bridge was subsequently validated (below).

## MP4 export via FlashbackMCP bridge (validated)

On 2026-12-17 the 26.2 instance was prepared for CLI-driven MP4 export:

- Flashback upgraded `0.43.1 → 0.43.4` (0.43.4 requires voicechat >=2.6.23;
  voicechat upgraded `2.6.22 → 2.6.23`). Old jars are in
  `versions/26.2-Fabric_0.19.3/mods-backup-20261217/`.
- FlashbackMCP `1.0.0+mc26.2` installed (SHA-256
  `258a6e43cd5275564ec8635c0c3fbd5b34e639afe44304c11339f503f8be4f87`); its
  server script is at `~/.flashback-mcp/server/flashback-mcp-server.mjs`.
  MCP was enabled in `config/flashback-mcp.json`; the mod writes the local
  authenticated discovery file `~/.flashback-mcp/bridge.json` when the game loads.
- **Vulkan workaround:** with Minecraft's default Vulkan backend, Sodium's
  renderer crashed the first export (`IllegalStateException: Cannot wait on a
  fence for the current submit` at `VKIndirectContext.rotate`). Setting
  `preferredGraphicsBackend:"opengl"` in `options.txt` (backup:
  `options.txt.backup-20261217-vulkan`) fixed export; the game now logs
  `Using graphics backend OpenGL`.
- **Short test:** FlashbackMCP `export_video` ticks 1211..1241, 640x360@30,
  H.264 (`h264_amf`) → `export-short-test.mp4`, 812,620 bytes; Windows shell
  reports 640x360, 30.00 fps.
- **Full export (CLI):** `node scripts/export-mp4.mjs --replay
  acceptance-trim-26.2-0-6000.zip --output exports/acceptance-trim-26.2-camera-1211-2768-1080p60.mp4
  --width 1920 --height 1080 --fps 60 --audio --no-gui` → 4,671 frames,
  duration 77.85 s, 196,910,606 bytes; MP4 atoms contain `vide`/`soun`, `avc1`
  and `mp4a`; Windows reports 1920x1080, 60.00 fps. The script took over the
  previously open replay, started the export, polled `status` to completion and
  verified the output file.

The CLI/client lives in `lib/flashback-bridge.js` and `scripts/export-mp4.mjs`.
It requires the game to be running (started once, kept open); it does not launch
Minecraft. FlashbackMCP is an external third-party mod/server, not bundled in
this repository.

### Interactive wizard + auto-launch (tested)

`scripts/export-wizard.mjs` lists the instance's replays from their metadata,
shows duration/size/CAMERA keyframes/export range, lets the user pick an index
and a tick/time range (ticks, `mm:ss`, `hh:mm:ss`, `30s`, `1m`), picks an output
path and then runs the export CLI. `export-mp4.cmd` is a double-click wrapper.

If the bridge is unreachable, the wizard runs `scripts/launch-pcl.ps1`, which
uses Windows UI Automation on PCL Living Fork to dismiss update/changelog/crash
dialogs, click **启动游戏** for `26.2-Fabric_0.19.3`, and wait for the Java
window. It first waits out PCL's post-exit world backup (a launch attempted
during backup is refused by PCL). Tested from a closed PCL/game state: auto
launch took ~76 s until the Java window appeared; bridge became ready shortly
after.

The wizard was also exercised for a real short export (selection → range →
output → export → poll): MC 26.2, ticks 1211..1241, 640x360@30 H.264 + MP3 →
`wizard-short-export.mp4`, 867,788 bytes, exit 0. The full 1080p60 export above
was produced with the same CLI invoked directly.

Finally the **full auto-launch path** was tested end to end: with Minecraft
closed, the wizard saw no bridge → ran `launch-pcl.ps1` → PCL launched
`26.2-Fabric_0.19.3` → the wizard waited for the FlashbackMCP bridge (`state=menu`)
→ opened the replay → exported ticks 1211..1231 at 640x360@30 (H.264 + MP3) →
`wizard-auto-test.mp4`, 493,212 bytes, exit 0. No manual game interaction was
needed beyond running the wizard.

### Launcher compatibility for auto-launch (tested 2026-12-17)

`scripts/launch-pcl.ps1` supports three PCL-family launchers. The wizard uses
`--pcl-path` when given; otherwise it prefers an installed
`PCL-Living-Fork-*.exe`, then auto-detects `Plain Craft Launcher 2.exe` or
`PCL2_CE*.exe` next to `.minecraft` (sibling of the versions folder).

| Launcher | Version | UIA launch mechanism | Tested result (game closed) |
|---|---|---|---|
| PCL Living Fork | 1.6.2 | native `BtnLaunch` + `InvokePattern` | exit 0, ~76 s to Java window |
| Plain Craft Launcher 2 (official) | 2.13.1.1 | `启动游戏` Text rect → foreground + one mouse click | exit 0, 49.4 s, bridge `state=menu` |
| PCL2 Community Edition (`PCL2_CE_Release_x64.exe`) | 2.15.0.0 | same text-rect click | exit 0, 73.6 s, bridge `state=menu` |

Notes from real runs:

- Official PCL / CE expose the custom launch button only as a `Text` element
  (`启动游戏`, automation id `LabText`), not an InvokePattern button. The helper
  takes its `BoundingRectangle`, brings the launcher to the foreground
  (`SetForegroundWindow`, restoring it if minimized), and sends a normal mouse
  click at its center, then restores the cursor position.
- PCL Living Fork starts `java.exe`; **PCL2 CE starts `javaw.exe`**. The helper
  detects both names.
- All three expose `LabVersion`; the helper checks it equals the target instance
  (`--game-dir` basename, default `26.2-Fabric_0.19.3`) before clicking and
  refuses with a clear message if another instance is selected.
- Logs live under different files in `<launcher folder>\\PCL`
  (`LF_log*.txt`, `Log*.txt`, `Log\\Launch-*.log`); the helper takes the newest
  of those and waits out PCL's post-exit backup window before clicking.
- `launch-pcl.ps1` is saved as UTF-8 with BOM so Windows PowerShell 5.1 reads
  its Chinese UI strings (`启动游戏` etc.) correctly. Keep the BOM when editing.

### Launcher-exported launch script fallback (tested 2026-12-19)

The wizard/helper also accepts a launch script exported by the launcher:
`--launch-script "<file.bat|file.cmd>"` (or env `MC_REPLAY_LAUNCH_SCRIPT`).
This bypasses PCL UI automation and works with any launcher that can export a
launch script.

- Inspected a user-supplied PCL script `启动 26.2-Fabric_0.19.3.bat`
  (`-Dminecraft.launcher.version=408`): its Java path, 96 classpath entries,
  assets, gameDir and natives folder all exist; the command targets
  `26.2-Fabric_0.19.3` with the expected modpack native dir.
- The original online PCL export embedded a real 1084-character access token
  (identical to `D:\\mc\\PCL\\LatestLaunch.bat`). Treat such exports as
  credentials: do not copy/print/publish/commit; tokens expire.
- The Desktop script was then replaced (mtime 16:44:58, size 10,312) with an
  **offline test-user** script: `--username test`, dummy UUID and dummy
  32-character accessToken (no JWT). It is safe to run for local automation,
  though its absolute paths and Java runtime are still machine-specific.
- Actual launch test via the new helper branch on the offline script
  (`launch-pcl.ps1 -LaunchScript "...\\启动 26.2-Fabric_0.19.3.bat"
  -VersionName 26.2-Fabric_0.19.3`): the script started MC 26.2 (pid 10064,
  window `Minecraft* 26.2`); the helper reported the running game and exited 0
  after 42.6 s. The FlashbackMCP bridge came up at `state=menu` with
  `gameDir=D:\\mc\\.minecraft\\versions\\26.2-Fabric_0.19.3`. The offline dummy
  token only causes a non-blocking Realms JWT parse warning in the log.
- The helper now matches the game window against the target major version
  (`VersionName`, e.g. `26.2`) so an unrelated Minecraft version window is not
  mistaken for the target instance.

### Self-contained portable bundle (built and tested 2026-12-19)

`D:\DSH\mc-replay-portable\` is a standalone, movable bundle (~1.28 GB, outside
this git repo): `.minecraft` + `runtime\java-runtime-epsilon` + `exports` +
`.setup` (build metadata/scripts) + `README.md`. The launch scripts live in the
version directory: `launch-offline.cmd` (wrapper) and `launch-offline.ps1`.

- **Fresh download:** `version_manifest_v2.json` and `26.2.json` from BMCLAPI
  (`https://bmclapi.bangbang93.com`); manifest entry SHA1
  `fee09fdb…` equals the official `piston-meta` JSON. Fresh 26.2 metadata uses
  asset index `5c8c41…` (586,566 bytes, 5059 objects, 462.25 MiB), not the
  older local `4050…` index. Fabric 0.19.3 profile came from BMCLAPI
  `fabric-meta`.
- **Merged profile:** fresh vanilla 26.2 JSON (131 libraries, including updated
  `org.lwjgl:lwjgl-freetype:3.4.1-mojang-2.15.0.3`) + 7 Fabric libraries =
  138 libraries in `26.2-Fabric_0.19.3.json`; Windows classpath = 95 allowed
  libraries + the 39,193,383-byte client jar = 96 entries.
- **Mirrors used:** client jar from `bmclapi2.bangbang93.com`; libraries and
  assets from BMCLAPI-compatible `bsmirror.hkmc.online` (MC光速镜像源), with
  `bmclapi2`/official fallbacks. The bsmirror TLS certificate is expired, so the
  downloader uses unverified TLS but verifies **every** file against its SHA1.
  Download counts/sizes: 138/138 libraries, 5059/5059 assets, client; final
  hash verification found **0 missing, 0 mismatched**. `client` failure caused
  by slow BMCLAPI endpoint was avoided by using bmclapi2.
- **Copied content:** existing Java runtime (100 MB), the instance mods
  (later slimmed to **6 active / 94 disabled**), `config`, options,
  `CustomSkinLoader`, sample replay
  `acceptance-trim-26.2-0-6000.zip` (+ `2026-10-05T13_01_12.zip`) and editor
  state. Portable `options.txt` is set to `preferredGraphicsBackend:"opengl"`,
  Flashback default export path points to the bundle's `exports`.
- **Mod slimming for reliable offline replay export (final: 6 active):**
  `mods/` keeps only `Flashback-0.43.4`, `flashback-mcp-1.0.0+mc26.2`,
  `fabric-api-0.161.0+26.2`, `chesttracker-2.8.3+26.2`,
  `yet_another_config_lib_v3-3.9.6+26.2-fabric` and
  `nuit-fabric-1.0.0-beta.4+mc26.2`; the other 94 files are in
  `disabled-mods/` (including pre-existing `.jar.disabled` files).
  - Essential (2 jars + `essential/` loader data) moved to `disabled-mods/`:
    its loader update prompt (`Updating Essential...` / Update Now / Skip
    Update) blocked the next offline launch. Setting
    `essential-loader.properties autoUpdate=off` did not remove the prompt.
  - Xaero world map / minimap / XaeroPlus (3 jars) moved to `disabled-mods/`:
    after Essential was removed, opening the replay threw
    `IllegalStateException: Registry is not frozen yet!` at
    `xaero.lib.common.config.channel.register.ConfigChannelRegistry.iterator`
    during `CommonEvents.serverStarting`.
  - Minimal-set probe: Flashback + MCP + fabric-api (+voicechat) alone failed
    opening the replay with `Missing registry: ResourceKey[minecraft:root /
    whereisit:criteria_supplier]`. Adding `chesttracker` + its dependency
    `yet_another_config_lib_v3` + `nuit` (+ViaFabricPlus/Jade/voicechat) worked;
    removing `voicechat`, `Jade`, `ViaFabricPlus` still worked; removing `nuit`
    then failed with `Missing registry: ResourceKey[minecraft:root /
    nuit:skybox_type]`. Thus chesttracker+YACL (whereisit registry) and nuit
    (nuit registry) are required for this sample replay; other mods including
    voicechat, Jade, ViaFabricPlus, Sodium and all Xaero mods are disabled.
- **Relative launch script:** `launch-offline.cmd` → `launch-offline.ps1`.
  `GAME_DIR=$PSScriptRoot`; `McHome=..\..`; classpath entries are resolved from
  `McHome`; natives/assets are in-bundle; Java defaults to
  `..\..\..\runtime\java-runtime-epsilon\bin\java.exe` (no absolute path).
  Override Java with a positional first argument / `-Java` / `MC_REPLAY_JAVA`
  (the wizard's new `--java <exe>` sets `MC_REPLAY_JAVA` for the helper). The
  account is offline `test` with a dummy UUID/token; Realms 401/JWT logs are
  expected and non-blocking.
- **Verified launch:** portable script through `launch-pcl.ps1 -LaunchScript`:
  exit 0 in 20.7–23.7 s with the final 6-mod set (earlier runs: 44.9 s with all
  mods, 38.3 s after disabling Essential); bridge then reached `state=menu`.
  Process audit confirmed
  `--gameDir`, `--assetsDir` and all classpath entries pointed into
  `D:\DSH\mc-replay-portable\...` (not the old instance); log reported
  OpenGL backend, Flashback 0.43.4 and FlashbackMCP 1.0.0.
- **Verified export from the portable bundle (final 6-mod set):**
  - Direct `scripts/export-mp4.mjs` smoke run: `exports\minimal6-smoke.mp4`
    (also `minimal-smoke.mp4` with an intermediate set), 640x360@30, ticks
    1211..1241, H.264 + MP3, 697,382 bytes, exit 0.
  - Full **agent auto-detect path**:
    `export-wizard.mjs --game-dir <portable version dir>` found
    `launch-offline.cmd`, launched it via the helper, waited for the bridge,
    opened the replay and exported ticks 1211..1241 at 640x360@30 →
    `exports\wizard-portable-auto.mp4`, **697,319 bytes**, exit 0.
  - Earlier, before the 6-mod slimming, the same path produced 712,096 bytes
    (`portable-smoke.mp4` 712,318 bytes); those outputs remain in `exports/`
    for comparison.

### One-click portable installer (tested 2026-12-19)

`scripts/setup-portable.mjs` (double-click wrapper: `setup-portable.cmd`) builds a
new bundle from scratch into `--target-dir` (default: sibling
`..\mc-replay-portable` next to the plugin repo). It downloads and verifies:

- MC 26.2 version JSON + asset index from BMCLAPI; client jar from BMCLAPI2 (curl);
  libraries and 5059 assets from MC Light Speed Mirror (`bsmirror.hkmc.online`,
  with `mirror.hkmc.online` / BMCLAPI2 / official fallbacks); Fabric 0.19.3
  profile from BMCLAPI fabric-meta
- 411-file Java 25 runtime `java-runtime-epsilon` **25.0.5.1-1** from Mojang's
  runtime list/manifest (BMCLAPI metadata, official piston-data for the files)
- the 6 minimal mods: 5 from Modrinth CDN, FlashbackMCP from its GitHub v1.0.0
  release; SHA1/size verified
- default `options.txt` (OpenGL), Flashback config with target-specific
  `defaultExportPath`, `config/flashback/imgui.ini`, merged
  `26.2-Fabric_0.19.3.json`, generated relative-path `launch-offline.ps1/.cmd`,
  and a README with BMCLAPI/MC Light Speed Mirror attribution

The installer is resumable: existing files with matching SHA1/size are skipped.
`--no-java` skips the 101 MB runtime download. It uses `curl.exe` for individual
mods and large files via `-k` (certificate-expired bsmirror/GitHub) but verifies
every hash; Node HTTP has a stall watchdog and fresh-connection agent.

**Fresh-directory test (`D:\DSH\mc-replay-install-test`):**

- Metadata/client/138 libraries/5059 assets/411 runtime files downloaded and
  verified; 5 of 6 mods downloaded fresh. The 202 MB Flashback jar from Modrinth
  was slow on this network (~30 KB/s single stream). The script's parallel
  1 MiB range downloader got 150/193 chunks in ~9 min before one range stalled,
  so for this test run the matching, SHA1-verified `Flashback-0.43.4` jar was
  seeded from the existing local bundle; the installer verified and skipped it.
- Installer then completed configs/launch scripts and exited 0; generated
  `install-report.json` records 138 libraries, 96 classpath entries (95 + client),
  6 mods, asset index `5c8c41…`, runtime `25.0.5.1-1`, and fresh installed Java
  reports `openjdk 25.0.5.1`.
- All 95 generated classpath library entries exist in the fresh target's
  `.minecraft\libraries`; generated Flashback `defaultExportPath` points to
  `D:\DSH\mc-replay-install-test\exports`; options has
  `preferredGraphicsBackend:"opengl"`.
- **Launch + export verification of the fresh target (passed):** the generated
  `launch-offline.cmd` through `launch-pcl.ps1 -LaunchScript` exited 0 in 23.2 s;
  the bridge came up as `state=menu` with `gameDir=D:\DSH\mc-replay-install-test\...`;
  `export-mp4.mjs` opened the sample replay and exported ticks 1211..1241 at
  640x360@30 (H.264 + MP3) to `exports\wizard-install-test.mp4` — **697,293
  bytes**, exit 0. This was tested while the user's 1.21.11 game was running;
  our 26.2 window was closed afterwards.
- **MCP config fix found by that test:** the installer initially omitted
  `config/flashback-mcp.json`, so the first fresh launch reached the title
  screen but never exposed the bridge. `setup-portable.mjs` now writes
  `config/flashback-mcp.json` with `enabled:true`, port `25599`, and a random
  64-hex token; after adding it the launch/bridge/export test above passed.
- Note for slow networks: if the 202 MB Flashback download times out, rerun the
  installer (verified files are skipped) or copy a matching Flashback jar into
  target `mods`; the installer verifies SHA1 and skips it. The parallel ranged
  downloader is implemented (1 MiB chunks, 32 connections, per-chunk retries,
  SHA1 verification) and was exercised for 150/193 chunks on this network; the
  final test used the cached-verified Flashback jar as described above.

Run the same checks on any recording:

```powershell
node scripts/acceptance.mjs <replay> [<replay> ...] [--keep] [--report report.json]
```

The harness writes only to a temp directory (sources are hashed before/after and
never modified). `--keep` keeps the generated outputs for manual in-game checks.

## Block-state tables

| Protocol | MC | Table | Source |
|---|---|---|---|
| 775 | 26.1 | `lib/data/blocks.26.1.json` | minecraft-data `pc/26.1/blocks.json` |
| 776 | 26.2 | `lib/data/blocks.26.2.json` | ghast-data 0.6.4 generated v26_2 table |
| 777 | 26.3 | `lib/data/blocks.26.3.json` | ghast-data 0.6.4 generated v26_3 table |

The chunk packet id also depends on the protocol: 45 for 26.1 / 26.2, 46 for 26.3.
Block decoding for pre-26.1 protocols is rejected with an explicit error.
