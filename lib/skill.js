/**
 * Embedded skill: teaches the agent HOW to work with Minecraft replays.
 *
 * Tools answer "what can I do"; this skill answers "what should I do, in what
 * order, and what can I honestly claim". Registered through ctx.skills.register()
 * so it ships and updates with the plugin itself — no separate files for the
 * user to install.
 */

export const SKILL_CONTENT = `# Working with Minecraft replays

You have ten tools (mc_replay_find / mc_replay_inspect / mc_replay_chunk /
mc_replay_trim / mc_replay_marker / mc_replay_splice / mc_replay_camera /
mc_replay_blocks / mc_replay_events / mc_replay_export) backed by a real parser.
This skill is the operating manual:
the workflow, the honest-inference rules, and the hard limits.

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
  MP4 encoding happens in Flashback's in-game Export dialog.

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

## Output style

- Lead with the answer, then the numbers that back it.
- When comparing chunks, use ratios ("3x the median"), not raw dumps.
- For trims: requested vs actual range on one line, e.g.
  "5:00-15:00 requested → 5:00-15:00 kept (no snap needed, 2 chunks, 23 MB)".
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
      + 'honest inference from packet statistics, and the hard limits of trimming.',
    whenToUse:
      'Use when the user mentions Minecraft replays, Flashback, ReplayMod, .mcpr files, '
      + 'recording editing/trimming, or asks what happened in a recording. Load before '
      + 'calling any mc_replay_* tool.',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'plugin:@local/mc-replay-tools',
    provider: 'runtime',
    content: SKILL_CONTENT,
  });
}
