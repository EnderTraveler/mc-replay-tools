# MC Replay Tools for DSH

Read and inspect Minecraft replay files directly from a DeepSeek Harness (DSH) agent,
with a visual structure panel in the Web UI.

Supports two replay formats:

| Format | Extension | What you get |
|---|---|---|
| **Flashback** (Moulberry) | `.zip` / `.flashback` | full action-level parse: per-chunk tick counts, snapshot size, action histograms, per-tick action grouping |
| **ReplayMod** | `.mcpr` | container entries, `metaData.json`, packet framing of `recording.tmcpr` / `recording.tmc` (count, timestamps, payload sizes) |

No dependencies. No Java. No Minecraft client needed — everything is parsed
from the archive bytes with Node built-ins (`node:zlib`, `node:fs`).

## What the agent can do

Three tools are registered for the agent:

- **`mc_replay_find`** — locate replay files on the machine. Scans common launcher
  layouts, including per-instance `versions/<name>/flashback/replays` and
  `versions/<name>/replay_recordings` directories used by PCL and similar launchers.
- **`mc_replay_inspect`** — inspect one replay: container entries, metadata, and
  (for Flashback) per-chunk tick counts, snapshot size, and action histograms.
- **`mc_replay_chunk`** — dump one Flashback chunk: action name table, snapshot
  size, per-tick action grouping, and byte offsets. This is the tool you use to
  find where a tick range starts before trimming.

Plus a "MC 回放" settings page in the Web UI: file list, timeline of chunks,
action distribution bars, per-chunk detail table, and compression ratios.

## Install

```powershell
dsh plugin add <path-to-this-repo> --profile <your-profile>
```

or through the DSH plugin manager with `install_bundle` pointed at the checkout
directory. Restart DSH afterwards so the host half loads.

## Format notes (learned the hard way)

These come from reading the Flashback source and verifying against real
recordings — they should save you the same reverse engineering.

### Flashback `.zip` layout

```
metadata.json            uuid/name/version_string/total_ticks/markers/chunks{...}/modVersions
c0.flashback … cN.flashback   one chunk per segment of the recording
icon.png                 thumbnail
level_chunk_cache        block cache for offline viewing
level_chunk_caches/<n>   split block caches
```

`metadata.json.chunks` maps every chunk name to `{duration, forcePlaySnapshot}`;
the sum of per-chunk `next_tick` counts must equal `total_ticks` — a good
integrity check that this plugin performs.

### Chunk binary (com.moulberry.flashback.io.ReplayWriter)

```
int32   magic 0xD780E884
varint  actionCount
actionCount × Identifier        (varint length + UTF-8)
int32   snapshotSize
snapshotSize bytes              snapshot section: initial world state
...     action stream: varint actionId, int32 byteLength, byteLength bytes
```

All integers are big-endian; varints are LEB128. The action table is
self-describing, so unknown future actions fail loudly instead of misparsing.
Observed actions include `next_tick`, `game_packet`, `move_entities`,
`level_chunk_cached`, `accurate_player_position_optional`,
`real_time_clock_optional`, `pov_changes_optional`.

### ReplayMod `.mcpr`

A zip whose packet stream entry is `recording.tmcpr` in current builds and
`recording.tmc` in older ones — handle both names. Each packet is
`int32 timestamp, int32 length, payload`. Field-level decoding needs a protocol
table per Minecraft version and is out of scope here; this plugin reports the
framing (count, first/last timestamp, payload histogram).

Trimming is Flashback-only by design: Flashback chunks carry a full world
snapshot at their start, so chunk-aligned cuts are lossless and safe. A
ReplayMod cut would need packet-level retiming (timestamps are absolute), so
`planFlashbackTrim` rejects `.mcpr` inputs with an explicit error instead of
producing something the game would choke on.

### Verified against real recordings

- Flashback 0.50.0 / MC 26.3: 31 chunks, 180,860 ticks (~150 min) — sum of
  per-chunk ticks matches `metadata.total_ticks` exactly.
- Flashback trim round-trip: cutting ticks 12000–24000 out of that recording
  yields a 23 MB archive (16% of the 141.7 MB source) that re-parses to
  exactly 2 chunks / 12,000 ticks; markers inside the range are re-based to
  the new timeline, markers outside are dropped.
- ReplayMod v1.20.4-2.6.20: 1,420 packets, last timestamp equals
  `metaData.duration` exactly.

## License

MIT
