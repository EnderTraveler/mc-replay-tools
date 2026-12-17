# Block-state tables

The block decoder maps global numeric block-state ids to registry names. A replay
picks the table for its `metadata.protocol_version`:

| File | MC / protocol | Blocks | Source |
|---|---|---|---|
| `blocks.26.1.json` | 26.1 / 775 | 1168 | PrismarineJS `minecraft-data` `pc/26.1/blocks.json` (full block metadata) |
| `blocks.26.2.json` | 26.2 / 776 | 1196 | generated from `ghast-data` 0.6.4 (`generated/v26_2/blocks.rs`) |
| `blocks.26.3.json` | 26.3 / 777 | 1286 | generated from `ghast-data` 0.6.4 (`generated/v26_3/blocks.rs`) |

The 26.2/26.3 tables are minimal `{id, name, minStateId, maxStateId}` entries
derived from the generated `STATE_BLOCK` array plus
`BLOCK_ID_NAMES_TEXT`/`BLOCK_ID_NAMES_ENDS` in ghast-data's per-version module.
ghast-data generates those tables from oracle dumps of the real 26.2/26.3 jars
(display fields come from `minecraft-data` 26.1 where the block already exists).
They were fetched from docs.rs on 2026-12-17. The wire layout those tables belong
to is documented at the top of `lib/blocks.js`.

Add a new table by appending `{id, name, minStateId, maxStateId}` entries and
registering its protocol in `tableSpecFor()` in `lib/blocks.js`.
