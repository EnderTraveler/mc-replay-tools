/**
 * Embedded skill: teaches the agent HOW to work with Minecraft replays.
 *
 * Tools answer "what can I do"; this skill answers "what should I do, in what
 * order, and what can I honestly claim". Registered through ctx.skills.register()
 * so it ships and updates with the plugin itself — no separate files for the
 * user to install.
 */

import { fileURLToPath } from 'node:url';

// Resolve from this file at runtime: every installation gets its own plugin
// root (a linked checkout, a bundle directory, etc.), so the skill never
// embeds a machine-specific absolute path.
const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/').replace(/\/+$/, '');

export const SKILL_CONTENT = `# Working with Minecraft replays

You have ten tools (mc_replay_find / mc_replay_inspect / mc_replay_chunk /
mc_replay_trim / mc_replay_marker / mc_replay_splice / mc_replay_camera /
mc_replay_blocks / mc_replay_events / mc_replay_export) backed by a real parser.
This skill is the operating manual:
the workflow, the honest-inference rules, and the hard limits.
Actual MP4 rendering is done by companion CLI scripts (not another tool) that
drive Flashback through the FlashbackMCP in-game bridge — see "Real MP4 export"
below. mc_replay_export itself only plans and prepares the scene export range.

## The mental model

A Flashback replay (.zip) is NOT a video. It is a packet stream:

    replay.zip = metadata.json + c0.flashback ... cN.flashback + caches

Each chunk starts with a full world SNAPSHOT (level chunks + entities +
config packets), followed by an action stream grouped into ticks
(1 tick = 1/20 s). Chunk boundaries are the only safe cut points.
ReplayMod (.mcpr) is a different beast: an absolute-timestamped packet
stream with no chunk structure; only find/inspect are supported for it.

## Standard workflow

1. **Find**: mc_replay_find. Report size + age; newest first.
2. **Inspect**: mc_replay_inspect (default full scan). Read the summary
   BEFORE proposing anything. Sanity-check: sum(chunk ticks) must equal
   total_ticks — if it does not, stop and report the discrepancy.
3. **Drill**: mc_replay_chunk when the user asks "what happened around X"
   or when choosing a cut point. One chunk of 6000 ticks samples fine with
   maxActions=100, maxTicks=20.
4. **Trim**: mc_replay_trim. ALWAYS preview first (execute:false), report
   the plan (requested vs actual ticks, snapping, markers), then execute
   on confirmation. Verify after: re-inspect the output and confirm
   chunk count + tick total match the plan.

## Editing tools (Flashback only)

- **mc_replay_marker** — add / overwrite / delete markers by tick.
  Marker shape: {description, colour, position?}. In-place edits keep a
  numbered .agent-backup snapshot and are re-parsed before landing; pass
  output to write a separate copy instead.
- **mc_replay_splice** — keep one or more tick ranges in playback order
  (the "cut out the middle" edit). Ranges snap outward to chunk
  boundaries, chunks are copied verbatim, and markers are rebased onto
  the new timeline. ALWAYS preview with execute:false first. Writes a NEW
  \`.spliced.zip\` — never the source.
- **mc_replay_blocks** — decode level_chunk_cache / level_chunk_caches
  packets into per-chunk block histograms (which blocks, how many).
  The histogram is world composition from cached chunk snapshots, NOT a
  timeline of block changes. The state-id table is selected by replay
  protocol (MC 26.1 / 26.2 / 26.3 bundled); ids outside the table show as
  unknown_state_N. The first packets are usually the spawn area.
- **mc_replay_camera** — read/write camera keyframes in the editor-state
  JSON (see below).
- **mc_replay_events** (read-only) — extract events from a Flashback replay
  (MC 26.1-26.3) with tick/time: system_chat (player chat lines, join/leave
  notices, death messages, command feedback), signed player_chat (sender
  uuid/name + plain message), player_info ADD_PLAYER (player_list_add) and
  player_remove (player_list_remove). Supports fromTick/toTick and limit/
  offset paging. Action-bar messages are skipped. Player-list events reflect
  the client's tab list changes, NOT a definite connection state.
- **mc_replay_export** (planning/prep only) — from an editor state, build a
  video export plan: scene, export tick range, duration/frame estimate,
  Flashback config resolution/fps/container/codec, suggested output path and
  camera-keyframe counts. With execute:true + fromTick/toTick it writes the
  scene exportStartTicks/exportEndTicks safely (backup + verification; needs
  the game closed/quiescent unless force). It does NOT render video: actual
  MP4 encoding is done by the FlashbackMCP bridge CLI/wizard described in
  "Real MP4 export" below.

After any edit, re-run mc_replay_inspect on the output and report what
changed. Do not claim the game opened the file unless the user confirms.

## What the data CAN tell you (infer freely, cite the metric)

- Recording shape: singleplayer vs server (metadata), duration, chunk count.
- Activity rhythm: game_packet count per chunk ≈ how much happened.
  Compare chunks against the median: 3x median = "busy period" (fights,
  big builds, redstone), near-zero move_entities = idle/AFK.
- Player presence: accurate_player_position_optional count ≈ how often
  precise player position was tracked (active play vs spectating).
- POV switches: pov_changes_optional count = camera/view changes.
- World loading: level_chunk_cached clusters = new terrain being loaded
  (exploration or teleports), mostly in early chunks.
- World composition: mc_replay_blocks histograms say which blocks and how
  many are in cached chunks (with the mapping caveats above).
- Chat/system messages: mc_replay_events decodes system_chat NBT text with
  ticks (MC 26.1-26.3 only). Unknown translation keys fall back to
  key[args] text rather than invented wording.
- Player list changes: player_list_add / player_list_remove events with
  UUID + cached name; player_chat gives sender uuid/name and plain message.
  These are tab-list visibility events, so a "remove" may be a vanish/plugin
  change rather than an actual disconnect. State that uncertainty.

## What the data CANNOT tell you (state this, never invent)

You CANNOT see: who placed or broke a block, when a block changed, mob types,
item interactions, inventory, scoreboard. Death messages are only visible
when the server sent them as system_chat text (mc_replay_events reports
those); player-list events are tab-list visibility, not proof of connection
state. Block histograms are cumulative world state, not events. Those
remaining details need protocol-level decoding — say so plainly and offer the
honest boundary + roadmap item instead of a story. Fabricating content from
packet sizes is the single worst failure mode here.

## Camera keyframes (the editor_states JSON)

The Flashback editor stores camera work in
GAME_DIR/flashback/editor_states/REPLAY_UUID.json. mc_replay_camera
reads/writes it with the same safety rules as the file tools:

- READ first: action:"read" dumps every track and keyframe tick. Check
  usedByPaths to confirm this state belongs to the replay the user means.
- The game AUTOSAVES this file every 30s. Writes are refused while the file
  was touched within 35s — that refusal is a feature. Tell the user to close
  the in-game editor, then retry (or pass force only when the game is
  definitely closed).
- Supported keyframe types (confirmed from official source + real files):
  camera {position:[x,y,z], yaw, pitch, roll}, camera_orbit {center, distance},
  track_entity {target:"<entity uuid>"}, freeze. Others (fov, tickrate,
  time, camera_shake, block_override, audio) are NOT supported yet — say so.
- set/delete entries may carry a scene index (scenes[scene]). Without it the
  current scene (sceneIndex) is used.
- In-place writes keep a numbered .agent-backup. Report the backup path.
- Camera work you cannot verify blind: after writing, tell the user to open
  the replay in Flashback and look. Never claim the shot "looks good".

## Real MP4 export (FlashbackMCP bridge; companion CLI)

The plugin's own scripts/ directory (resolved at runtime for this installation:
${PLUGIN_ROOT}) ships two scripts that actually render video through Flashback +
FlashbackMCP. Never assume another user's plugin is at the same absolute path:
the path is derived from where this plugin is installed.

- scripts/export-wizard.mjs — for a human user: lists replays with duration and
  camera/export range, asks for a replay number, tick/time range (ticks,
  mm:ss, hh:mm:ss, 30s), and output path. If the game is not running it
  auto-launches Minecraft through a supported PCL launcher (PCL Living Fork,
  official Plain Craft Launcher 2, or PCL2 CE), waits for the FlashbackMCP
  bridge, opens the replay and renders. Double-click export-mp4.cmd to use it.
  When several launchers exist, choose one explicitly with
  --pcl-path "D:\\path\\to\\launcher.exe".
  If the Minecraft instance is not at the CLI's default location, pass
  --game-dir "<path to the version directory>" (the folder containing mods/
  and flashback/).
  If that version directory contains launch-offline.cmd (a self-contained
  offline bundle with its own libraries/assets and optionally its own Java
  runtime), the wizard detects and runs it automatically instead of using PCL
  UI automation. Pass --java "<java.exe>" when the bundle has no bundled
  runtime or a different Java is required.
  To build such a bundle from scratch, run node scripts/setup-portable.mjs
  (or double-click setup-portable.cmd in the plugin root). It downloads
  MC 26.2 + Fabric 0.19.3, 138 libraries, 5059 assets, the Java 25 runtime and
  the 6 required mods from BMCLAPI / MC Light Speed Mirror / Modrinth / GitHub,
  then writes configs and relative-path launch scripts. Use --target-dir <dir>
  to choose the output (default: sibling mc-replay-portable next to the repo)
  and --no-java to skip the runtime. It is resumable, SHA1-verified, and can
  take several minutes (the Flashback jar alone is ~202 MB).
  Alternatively, any launcher that can export a launch script can be used:
  pass --launch-script "<path to .bat or .cmd>" and the wizard runs that
  script instead of PCL UI automation. Exported launch scripts commonly embed
  the account access token: treat them as credentials, never print/copy/commit
  or share their contents, and ask the user to export a fresh one if it expires.
- scripts/export-mp4.mjs — non-interactive CLI for agents. It opens/reuses the
  replay, starts the Flashback export, polls status until done, and verifies
  the output file exists. Run it from the plugin folder, for example:

    node scripts/export-mp4.mjs --replay <replay-file-name> --output exports/out.mp4 --width 1920 --height 1080 --fps 60 --audio --no-gui

  Without --from-tick/--to-tick it uses the scene export range stored in the
  editor state. --no-wait starts and returns immediately; --timeout <seconds>
  limits how long the CLI waits. See node scripts/export-mp4.mjs --help.

Requirements and limits:

- Minecraft must be running in windowed mode (Flashback cannot export in
  fullscreen) on an instance with Flashback >=0.43.3 and FlashbackMCP with its
  MCP server enabled. The mod writes ~/.flashback-mcp/bridge.json.
- The bridge is game-level, so any launcher works once the game is running
  with MCP enabled. Auto-launch only supports the PCL variants above; on
  another launcher, ask the user to start the game first or supply a
  launcher-exported .bat/.cmd via --launch-script.
- A launcher-exported launch script may contain a personal access token.
  Keep it private; do not paste its contents into chat, commit it, or copy it
  into the repository. If launch authentication fails, ask for a fresh export.
- The export range is half-open [start, end) in ticks. mc_replay_export can
  safely prepare exportStartTicks/exportEndTicks in the editor state, but it
  does not encode.
- On this machine Minecraft 26.2's default Vulkan backend + Sodium crashed
  Flashback export ("Cannot wait on a fence for the current submit").
  options.txt was switched to preferredGraphicsBackend:"opengl" to fix it; if
  export crashes on a similar instance, check that setting and windowed mode.
- Rendering is slow: a 77.85 s 1080p60 clip is 4,671 frames and can take
  minutes. Say so before starting, and do not promise instant output.

Rules for the agent:

- Only claim an MP4 exists after the CLI reports success and the output file
  exists (non-zero size). The CLI's success line is "MP4 ready: <path> (<N> bytes)".
- Prefer explicit --output and --from-tick/--to-tick when the user gave them;
  otherwise state the range the CLI used.
- Report the output path plus the concrete facts the CLI returned: file size,
  tick range, resolution/fps, and whether audio was included. Never invent a
  render result from the plan alone.

## Hard limits (do not cross)

- Trimming/splicing is Flashback-only. .mcpr inputs are rejected by design —
  do not try to work around it.
- Cut points snap to chunk boundaries (usually 6000-tick granularity).
  If the user wants second-precision cuts, explain WHY (chunk = world
  snapshot; mid-chunk cuts would start playback inside an unloaded world).
- A replay missing markers is normal (they are optional); do not treat
  zero markers as corruption.
- trim and splice ALWAYS write a NEW file (default name beside the source);
  they refuse to overwrite the source. Say where the output landed.
- mc_replay_marker and mc_replay_camera may edit in place, but only with a
  .agent-backup snapshot left behind; tell the user where it is.
- mc_replay_blocks needs level_chunk_cache or level_chunk_caches/ in the
  archive. If absent, say block data is unavailable — do not guess.
- Do not claim an MP4 was rendered because mc_replay_export returned a plan.
  Rendering only happens through the FlashbackMCP bridge CLI/wizard; the game
  must be running and the output file must actually exist.
- Do not start Minecraft just to "check" when the user only asked for a plan.
  Launching the game (or using the wizard's auto-launch) is for a requested
  render; fullscreen export is not supported.
- Never commit, publish or paste the contents of a launcher-exported
  .bat/.cmd launch script: it may embed the user's Minecraft access token.

## Output style

- Lead with the answer, then the numbers that back it.
- When comparing chunks, use ratios ("3x the median"), not raw dumps.
- For trims: requested vs actual range on one line, e.g.
  "5:00-15:00 requested → 5:00-15:00 kept (no snap needed, 2 chunks, 23 MB)".
- For render results: output path + size + tick range/resolution/fps/audio,
  e.g. "exports/out.mp4 — 196,910,606 bytes, ticks 1211-2768, 1920x1080@60fps,
  H.264 + MP3".
- Every inference gets a confidence marker and its metric. No metric,
  no claim.
`;

/** Register the embedded skill. Returns a disposer; no-op without the service. */
export function registerReplaySkill(ctx) {
  const skills = ctx.skills ?? ctx.get?.('skills');
  if (!skills || typeof skills.register !== 'function') return () => {};
  return skills.register({
    name: 'mc-replay',
    description:
      'Operate Minecraft replay files with the mc_replay_* tools: parsing workflow, '
      + 'honest inference from packet statistics, the hard limits of trimming, and '
      + 'MP4 export via the companion FlashbackMCP CLI/wizard.',
    whenToUse:
      'Use when the user mentions Minecraft replays, Flashback, ReplayMod, .mcpr files, '
      + 'recording editing/trimming, exporting/rendering MP4 video, or asks what happened '
      + 'in a recording. Load before calling any mc_replay_* tool or export script.',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'plugin:@local/mc-replay-tools',
    provider: 'runtime',
    content: SKILL_CONTENT,
  });
}
