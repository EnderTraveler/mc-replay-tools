# Compatibility matrix

## DeepSeek Harness

| DSH version | Status | Evidence |
|---|---|---|
| `0.3.0-rc.3` | ✅ installed and live-verified in the `desktop` profile | `plugin_manager install_bundle` applied; all 9 `mc_replay_*` tools registered; `settings.section` occupant `mc-replay-tools` active; skill `mc-replay` loaded; live find/inspect/chunk/trim/marker/splice/blocks calls succeeded on synthetic + real recordings |

`package.json` declares `engines.dsh: "^0.3.0-rc.3"` so older DSH releases are
refused by the loader instead of failing at runtime. CI runs the dependency-free
test suite on Node 20/22/24 (Linux + Windows); DSH itself is not started in CI.

## Minecraft / Flashback

| Recording | Protocol | inspect | trim | marker | splice | blocks | camera state |
|---|---|---|---|---|---|---|---|
| MC 26.3, 37 chunks / 202,161 ticks, 186.9 MB | 777 | ✅ | ✅ | ✅ | ✅ | ✅ 26.3 table | no editor state present |
| MC 26.2, 2 chunks / 8,274 ticks, 14.4 MB | 776 | ✅ | ✅ | ✅ | ✅ | ✅ 26.2 table | no editor state present |
| MC 26.2, 10 chunks / 57,295 ticks, 108.2 MB | 776 | ✅ (fast) | — | — | — | ✅ 26.2 table | — |
| MC 1.21.11, 1 chunk / 1,684 ticks, 2.5 MB | 774 | ✅ | ✅ | ✅ | ✅ | ❌ decoder supports 26.1+ only (explicit error) | ✅ read + write-on-copy |
| ReplayMod 1.21.1, 980,828 packets, 31.8 MB | 767 | ✅ full scan; last timestamp 5,691,148 = duration | — | — | — | — | — |

"✅" for trim/marker/splice/blocks means the acceptance run re-parsed the output
and verified tick sums / marker round-trip; the trimmed files were **not** opened
in the Minecraft client during this run.

`mc_replay_events` decoding was additionally checked on real recordings:

| Recording | Result |
|---|---|
| MC 26.3, 187 MB / 37 chunks | 168 events: 163 chat (`system_chat`), 2 `player_list_add`, 3 `player_list_remove`; 0 malformed; 14 action-bar messages skipped; first lines `<Nero223333> 有木头吗`, `<EnderTraveler> 没木` |
| MC 26.2, 108 MB / 10 chunks | 156 events: 152 chat (`system_chat`), 3 `player_list_add`, 1 `player_list_remove`; 0 malformed; 1,428 action-bar messages skipped |

Scope: `system_chat`, signed `player_chat` (synthetic fixture covered; real
recordings contained none), `player_info` ADD_PLAYER and `player_remove`. A
player-list event is the client's tab-list view, not proof of real connection
state. Unknown translation keys fall back to `key[args]` text.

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
