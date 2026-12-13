<div align="center">

# ⏱️ mc-replay-tools

**让 AI Agent 看懂并剪辑 Minecraft 回放文件**

Parse, inspect and **losslessly trim** Minecraft Flashback / ReplayMod recordings —
directly from your DeepSeek Harness agent, with zero dependencies.

[![format](https://img.shields.io/badge/format-Flashback_%7C_ReplayMod-blue)]()
[![deps](https://img.shields.io/badge/dependencies-0-brightgreen)]()
[![java](https://img.shields.io/badge/Java-not_required-black)]()
[![game](https://img.shields.io/badge/game_client-not_required-black)]()
[![license](https://img.shields.io/badge/license-MIT-informational)]()

*English below · 中文文档为主*

</div>

---

## 这是什么

一个 DSH 插件，让对话里的 AI Agent 获得三种"超能力"：

1. **看懂回放** —— `mc_replay_inspect` 一条命令，把 141 MB 的录像解构成
   逐 chunk 的 tick 数、快照体积、动作直方图；
2. **找到任何回放** —— `mc_replay_find` 自动扫描 PCL/HMCL 等启动器的
   `versions/<整合包>/flashback/replays` 目录；
3. **无损剪辑** —— `mc_replay_trim` 按时间轴裁剪，141.7 MB → 23 MB 只需
   **395 毫秒**，产物可直接被游戏打开。

外加一个 Web 面板：时间轴拖选区间、剪辑预演、一键导出。

> **为什么是无损的？** Flashback 每个 chunk 开头都带完整世界快照
> （区块 + 实体 + 配置包），所以按 chunk 边界切割 = 天然安全的切点。
> 保留的 chunk 直接搬运原始压缩字节，**不重新压缩**——画质零损失，
> 速度只受磁盘顺序读写限制。

## 快速开始

```powershell
git clone https://github.com/EnderTraveler/mc-replay-tools.git
dsh plugin add <clone 目录> --profile <你的 profile>
# 重启 DSH
```

然后直接对 Agent 说：

> *"帮我找一下最近的回放，把那个 150 分钟的裁出 10:00 到 20:00 的一段"*

Agent 会依次调用 `mc_replay_find` → `mc_replay_inspect` → `mc_replay_trim`，
全程你只需要确认一次输出路径。

## Agent 工具一览

| 工具 | 作用 |
|---|---|
| `mc_replay_find` | 扫描本机回放文件（按修改时间倒序）。认识 PCL 的 `versions/<name>/flashback/replays` 布局 |
| `mc_replay_inspect` | 解析单个回放：容器条目、metadata、逐 chunk 统计。剪辑前必看 |
| `mc_replay_chunk` | 深挖一个 chunk：动作名表、快照大小、逐 tick 动作分组、字节偏移 |
| `mc_replay_trim` | 裁剪导出。传近似 tick 即可——**边界自动对齐到 chunk 起点**；`execute:false` 只出预演 |

## Web 面板

设置 → **MC 回放**：

- 回放文件列表（自动扫描）
- **可拖选的时间轴**：按住拖动框选要保留的区间，选中 chunk 高亮
- 实时预演：保留几个 chunk / 裁掉多少分钟 / 约多大体积
- 动作分布条形图 + 逐 chunk 明细 + 压缩率

## 验证数据（真实录像，非合成样本）

| 测试 | 结果 |
|---|---|
| Flashback 0.50.0 / MC 26.3，150.7 分钟录像 | 31 chunks 全部解析成功 |
| 完整性校验 | Σ(chunk next_tick) = 180,860 = `metadata.total_ticks` **精确相等** |
| 裁剪 12000–24000 ticks | 141.7 MB → 23.0 MB（**×0.16**），395 ms，产物重解析 2 chunks / 12,000 ticks 精确吻合 |
| Marker 处理 | 区间内 marker 平移到新时间轴，区间外剔除，逐项验证 |
| 全范围裁剪往返 | ratio = 1.000，无损 |
| ReplayMod 1.20.4 包帧扫描 | 1,420 包，末包时间戳 = `metaData.duration` 精确相等 |

## 格式文档（逆向所得，欢迎引用）

以下内容来自阅读 Flashback 源码并用真实录像逐字节验证，给需要造轮子的你：

### Flashback `.zip` 布局

```
metadata.json                  uuid / name / total_ticks / markers / chunks{...} / modVersions
c0.flashback … cN.flashback    每段录像一个 chunk
icon.png                       缩略图
level_chunk_cache              方块缓存（离线观看用）
level_chunk_caches/<n>         分片方块缓存
```

`chunks` 表把每个 chunk 映射到 `{duration, forcePlaySnapshot}`；
Σ(每 chunk 的 `next_tick` 数) 必须等于 `total_ticks`——本插件执行此完整性校验。

### chunk 二进制（`com.moulberry.flashback.io.ReplayWriter`）

```
int32   magic 0xD780E884
varint  actionCount
actionCount × Identifier        (varint 长度 + UTF-8)
int32   snapshotSize
snapshotSize 字节                快照段：世界初始状态
...     动作流: varint actionId, int32 byteLength, byteLength 字节
```

所有整数**大端**；varint 为 LEB128。动作表自描述——遇到未知的未来动作会
**显式报错**而不是静默错解。实测动作包括 `next_tick`、`game_packet`、
`move_entities`、`level_chunk_cached`、`accurate_player_position_optional`、
`real_time_clock_optional`、`pov_changes_optional`。

### ReplayMod `.mcpr`

数据流条目在新版叫 `recording.tmcpr`，旧版叫 `recording.tmc`——**两个名字都要处理**。
每包为 `int32 timestamp, int32 length, payload`。字段级解码需要按 MC 版本的
协议表，超出本插件范围；本插件报告帧层信息（包数、首末时间戳、载荷分布）。

### 设计边界：为什么裁剪只支持 Flashback

Flashback chunk 开头带完整世界快照 → chunk 对齐切割天然无损。
而 `.mcpr` 的时间戳是**绝对值**，裁剪必须逐包重写时间轴并处理 join-game 状态，
是另一个量级的工程。因此 `planFlashbackTrim` 对 `.mcpr` 输入**显式报错**，
绝不产出游戏打不开的文件。

## 架构

```
index.js        Host 侧：4 个 agent 工具 + REST API（/api/mc-replay/*）
client.js       Web 面板：时间轴拖选 / 预演 / 导出（React, 零构建）
lib/zip.js      自研 ZIP 读写器：中央目录解析 + verbatim 字节搬运 + CRC32
lib/flashback.js chunk 二进制解析：magic / 动作表 / 快照 / 动作流游标
lib/replay.js   统一门面：格式探测、Flashback 与 ReplayMod 分析、缓存
lib/trim.js     裁剪引擎：chunk 对齐计划 + marker 重映射 + metadata 重写
```

零 npm 依赖，只用 `node:fs` / `node:zlib` / `node:crypto`。

---

<div align="center">

### English

**mc-replay-tools** gives a DeepSeek Harness AI agent eyes and scissors for
Minecraft replays.

**Four agent tools** — `mc_replay_find` (scan the machine for recordings,
including PCL-style per-instance folders), `mc_replay_inspect` (container +
metadata + per-chunk statistics), `mc_replay_chunk` (byte-level chunk drill-down),
and `mc_replay_trim` (lossless cutting with chunk-boundary snapping).

**Lossless trimming, verified**: each Flashback chunk starts with a full world
snapshot, so chunk-aligned cuts are inherently safe — retained chunks are copied
byte-for-byte without recompression. Cutting ticks 12000–24000 from a real
150-minute recording: 141.7 MB → 23.0 MB in 395 ms, and the output re-parses to
exactly the planned 2 chunks / 12,000 ticks. Markers inside the range are re-based
onto the new timeline; markers outside are dropped.

**Also included**: a Web panel with a drag-select chunk timeline, live trim
preview, and one-click export.

**Zero dependencies** — Node built-ins only (`node:fs`, `node:zlib`,
`node:crypto`). No Java. No Minecraft client. A hand-rolled ZIP reader/writer
handles central-directory parsing, verbatim raw-entry copying, and CRC-32.

Install: `dsh plugin add <this-repo> --profile <profile>`, restart DSH, then
just ask your agent in plain language.

**Format documentation above is reverse-engineered from the Flashback source
and verified byte-by-byte against real recordings** — take it, use it, build
on it.

License: MIT

</div>
