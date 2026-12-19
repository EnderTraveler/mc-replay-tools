<div align="center">

# ⏱️ mc-replay-tools

**让 AI Agent 看懂、剪辑并导出 Minecraft Flashback 文件**

Let your DeepSeek Harness agent inspect, edit and export Minecraft Flashback recordings —
including real MP4 rendering through FlashbackMCP.

[![format](https://img.shields.io/badge/format-Flashback-blue)]()
[![deps](https://img.shields.io/badge/dependencies-0-brightgreen)]()
[![java](https://img.shields.io/badge/Java-25_for_MP4_export-red)]()
[![game](https://img.shields.io/badge/game_client-required_for_MP4-yellow)]()
[![license](https://img.shields.io/badge/license-MIT-informational)]()

**中文** · [English](README.en.md)

</div>

---

## 这是什么

一个 DSH 插件，主线是让对话里的 AI Agent 直接完成 **Flashback 文件的剪辑和 MP4 导出**：

1. **找到并看懂 Flashback 文件** —— `mc_replay_find` 自动扫描 PCL/HMCL 等启动器的
   `versions/<实例>/flashback/replays`；`mc_replay_inspect` / `mc_replay_chunk` 把录像解构成
   逐 chunk tick 数、快照体积、动作直方图和动作级细节；
2. **剪辑 Flashback 文件** —— `mc_replay_trim` 按时间轴无损裁剪，`mc_replay_splice` 做多段拼接，
   `mc_replay_marker` 管理 marker，`mc_replay_camera` 写入镜头关键帧；产物仍可被 Flashback 打开；
3. **导出 MP4** —— `mc_replay_export` 生成导出计划并安全写入场景范围；
   `scripts/export-wizard.mjs` / `scripts/export-mp4.mjs` 通过 FlashbackMCP bridge 调用游戏内
   Flashback 渲染器，实际产出 MP4 并等待完成。

外加一个 Web 面板：时间轴拖选区间、裁剪预演、导出。

> **为什么是无损的？** Flashback 每个 chunk 开头都带完整世界快照
> （区块 + 实体 + 配置包），所以按 chunk 边界切割 = 天然安全的切点。
> 保留的 chunk 直接搬运原始压缩字节，不重新压缩——画质零损失。

**格式范围**：Flashback（`.zip` / `.flashback`）。裁剪、拼接、marker、镜头关键帧和 MP4 导出均围绕 Flashback 设计；其它录像格式不在当前支持范围内。

## 快速开始

### 1. 安装插件

```powershell
git clone https://github.com/EnderTraveler/mc-replay-tools.git
dsh plugin add <clone 目录> --profile <你的 profile>
# 重启 DSH
```

### 2. 准备 Flashback 环境

- **已有 Flashback 环境**：确保实例里装了 Flashback、Fabric API、FlashbackMCP，并在游戏里启用过 FlashbackMCP（MCP 菜单里选一次）。准备好要剪的 `.zip` 文件，直接进入第 3 步。
- **从零搭一个可复现的环境**：双击仓库根目录的 `setup-portable.cmd`，或者运行：

```powershell
node scripts/setup-portable.mjs --target-dir "D:\some\dir\mc-replay-portable"
```

它会自动下载 Minecraft 26.2 + Fabric 0.19.3 + Flashback/FlashbackMCP 及依赖 + Java 25，写入默认配置、已启用 bridge 的 `config\flashback-mcp.json` 和 `launch-offline.cmd`。装好后把录像 `.zip` 放进
`<目标>\.minecraft\versions\26.2-Fabric_0.19.3\flashback\replays\`。

### 3. 让 Agent 剪辑并导出

直接对 Agent 说：

> *"帮我找一下最近的 Flashback 录像，把那个 150 分钟的裁出 10:00 到 20:00；先给我预演，确认后用 640×360@30 导出 MP4 到 exports/。"*

Agent 会按内置 skill 的流程：`mc_replay_find` → `mc_replay_inspect`（校验 tick 总和）→ `mc_replay_trim`（先 `execute:false` 预演，确认后执行）→ `mc_replay_export` 写入场景导出范围 → 调用 `scripts/export-wizard.mjs` 或 `scripts/export-mp4.mjs` 通过 FlashbackMCP bridge 渲染 MP4，并确认输出文件存在。

也可以先手动跑一次导出向导（会自动发现便携包的 `launch-offline.cmd`）：

```powershell
node scripts/export-wizard.mjs --game-dir "D:\some\dir\mc-replay-portable\.minecraft\versions\26.2-Fabric_0.19.3"
```

向导会列出录像和范围、启动或连接游戏、导出 MP4。**Agent 的终点是交付可播放的 MP4，而不只是裁剪计划。**

## Agent 工具一览

| 工具 | 作用 |
|---|---|
| `mc_replay_find` | 扫描本机 Flashback 录像（按修改时间倒序）。认识 PCL 的 `versions/<name>/flashback/replays` 布局 |
| `mc_replay_inspect` | 解析单个 Flashback 录像：容器条目、metadata、逐 chunk 统计 |
| `mc_replay_chunk` | 深挖一个 chunk：动作名表、快照大小、逐 tick 动作分组、字节偏移 |
| `mc_replay_trim` | 裁剪 Flashback 文件。传近似 tick 即可——**边界自动对齐到 chunk 起点**；`execute:false` 只出预演 |
| `mc_replay_marker` | 标记增删改。原地编辑自动备份，写后重解析验证 |
| `mc_replay_splice` | 多段拼接：删中间段/多区间重排，marker 自动重映射 |
| `mc_replay_camera` | 摄像头关键帧读写（编辑器 editor_states JSON）：camera 定点/ camera_orbit 环绕/ track_entity 跟拍/ freeze 定格。游戏 30 秒自动保存该文件——写入前有 35 秒静默锁检，需先关闭游戏内编辑器 |
| `mc_replay_blocks` | 从 `level_chunk_cache` / `level_chunk_caches/`（全部 shard）解码区块包，输出逐区块方块直方图；按回放协议选择 MC 26.1 / 26.2 / 26.3 映射表，表外 state id 显示为 `unknown_state_N` |
| `mc_replay_events` | 从 Flashback（MC 26.1–26.3）解码事件，带 tick 与秒数：`system_chat`（玩家聊天、进退服与死亡提示、命令反馈）、签名 `player_chat`（发送者 + 明文）、`player_info` ADD_PLAYER（`player_list_add`）与 `player_remove`（`player_list_remove`）；支持 `fromTick` / `toTick` 与 `limit` / `offset`。玩家列表代表客户端 tab 列表变化，不等同于确定的连接状态 |
| `mc_replay_export` | 从 editor state 生成 Flashback 视频导出计划：场景、导出 tick 范围、时长/帧数估算、Flashback 配置里的分辨率/fps/容器/编码器、输出路径建议、CAMERA 关键帧统计；`execute:true` + `fromTick`/`toTick` 会把 In/Out 范围安全写入场景（备份 + 重解析验证）。**不负责实际编码/渲染**；实际 MP4 由随插件附带的 `scripts/export-mp4.mjs` / `export-wizard.mjs` 通过 FlashbackMCP bridge 生成（见“MP4 导出”） |

**自带 skill**：插件内置一个 `mc-replay` skill（操作手册），Agent 加载后即掌握
标准工作流（找→析→钻→剪→导出，先预演再执行）、"从动作数据可以诚实地推断什么 /
不能推断什么"的边界，以及全部硬限制——避免 Agent 从包体积编造"击杀叙事"。
skill 随插件自动注册，无需单独安装。

## Web 面板

设置 → **MC 回放**：

- Flashback 文件列表（自动扫描）
- **可拖选的时间轴**：按住拖动框选要保留的区间，选中 chunk 高亮
- 实时预演：保留几个 chunk / 裁掉多少分钟 / 约多大体积
- 动作分布条形图 + 逐 chunk 明细 + 压缩率
- 聊天 / 系统消息面板：按需解码 `system_chat`、分页加载更多（MC 26.1–26.3）

## 验证数据（真实录像，非合成样本）

| 测试 | 结果 |
|---|---|
| Flashback 0.50.0 / MC 26.3，150.7 分钟录像 | 31 chunks 全部解析成功 |
| 完整性校验 | Σ(chunk next_tick) = 180,860 = `metadata.total_ticks` 精确相等 |
| 裁剪 12000–24000 ticks | 141.7 MB → 23.0 MB（×0.16），395 ms，产物重解析 2 chunks / 12,000 ticks 精确吻合 |
| Marker 处理 | 区间内 marker 平移到新时间轴，区间外剔除，逐项验证 |
| 全范围裁剪往返 | ratio = 1.000 |
| 游戏内打开裁剪产物 | MC 26.2 / Flashback 0.43.1：`acceptance-trim-26.2-0-6000.zip` 接受注册表不一致提示后加载无报错（2026-12-17 实测） |

## 格式文档（逆向所得，欢迎引用）

以下内容来自阅读 Flashback 源码并用真实录像逐字节验证：

### Flashback `.zip` 布局

```
metadata.json                  uuid / name / total_ticks / markers / chunks{...} / modVersions
c0.flashback … cN.flashback    每段录像一个 chunk
icon.png                       缩略图
level_chunk_cache              方块缓存（离线观看用）
level_chunk_caches/<n>         分片方块缓存
```

`chunks` 表把每个 chunk 映射到 `{duration, forcePlaySnapshot}`；
Σ(每 chunk 的 `next_tick` 数) 必须等于 `total_ticks`——内置 skill 要求 Agent 在完整扫描后核对两者是否相等。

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
显式报错而不是静默错解。实测动作包括 `next_tick`、`game_packet`、
`move_entities`、`level_chunk_cached`、`accurate_player_position_optional`、
`real_time_clock_optional`、`pov_changes_optional`。

### 设计边界：裁剪按 Flashback chunk 对齐

Flashback chunk 开头带完整世界快照 → chunk 对齐切割天然无损。裁剪、拼接和 marker 重映射都按 chunk 边界工作；
对不支持的输入会显式报错，不产出游戏打不开的文件。

## 架构

```
index.js        Host 侧：10 个 agent 工具 + REST API（/api/mc-replay/*）
client.js       Web 面板：时间轴拖选 / 预演 / 导出（React, 零构建）
lib/zip.js      自研 ZIP 读写器：按需读取条目字节（不整包读入内存）+ 原样搬运压缩字节 + CRC32 读写校验
lib/flashback.js chunk 二进制解析：magic / 动作表 / 快照 / 动作流游标
lib/replay.js   统一门面：格式探测、Flashback 分析、缓存
lib/trim.js     裁剪引擎：chunk 对齐计划 + marker 重映射 + metadata 重写
lib/markers.js  marker 增删改：schema 校验 + 备份 + 重解析验证
lib/splice.js   多段拼接：chunk 对齐 + marker 重映射 + 缓存保留
lib/editor-state.js 摄像头关键帧读写（35 秒静默锁检 + 备份）
lib/blocks.js   方块构成：解码区块缓存为逐区块直方图
lib/nbt.js      网络 NBT 读取器（命名省略的根 + 全部标签类型，带边界检查）
lib/events.js   事件提取：system_chat / player_chat / player_info / player_remove
lib/export.js   视频导出计划：Flashback 配置 + editor state 导出范围 + 帧数/输出建议
lib/flashback-bridge.js  FlashbackMCP bridge 本机 HTTP 客户端（status / open_replay / export_video）
lib/output.js   输出路径：`.zip` / `.flashback` 默认命名 + 防覆盖源文件
scripts/acceptance.mjs  真实回放验收：临时输出 + tick 和 / 源文件哈希等不变量断言
scripts/export-mp4.mjs  常驻渲染守护导出 CLI：游戏开一次，之后多次导出 MP4
scripts/export-wizard.mjs  交互式导出向导：选 Flashback 录像/时间范围 → 自动启动游戏 → 导出
scripts/launch-pcl.ps1    通过 PCL 的 UI 自动化启动 Minecraft（供向导调用）
scripts/setup-portable.mjs  一键下载并构建便携 Flashback 环境（MC 26.2 + Fabric + Java 25 + 6 个必需模组）
scripts/portable-defaults/  便携包默认 options / Flashback / FlashbackMCP 配置与 README 模板
test/           node --test 合成回放回归测试（无外部依赖）
docs/COMPATIBILITY.md  已验证的 DSH / MC 版本兼容矩阵
```

零 npm 依赖，只用 `node:fs` / `node:zlib` / `node:crypto`。

## 测试

```powershell
node --test
```

测试用合成的 Flashback 归档覆盖：解析、ZIP 写入/原样搬运、裁剪、marker、拼接、
缓存发现、editor-state 场景写入与备份保留、REST 参数校验。

真实回放验收（只往临时目录写输出，源文件哈希前后校验）：

```powershell
node scripts/acceptance.mjs <replay> [<replay> ...] --report acceptance.json
```

兼容矩阵与实测结果见 [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)。

## MP4 导出（FlashbackMCP bridge）

实际视频编码由游戏内 Flashback 渲染器完成；插件通过 [FlashbackMCP](https://github.com/Jepez00/FlashbackMCP)
的本地认证 bridge（`~/.flashback-mcp/bridge.json`）编排导出。前置：

- Minecraft 26.2 Fabric + Flashback `>=0.43.3`（本机 `0.43.4`）+ Fabric API
- [FlashbackMCP](https://github.com/Jepez00/FlashbackMCP) `1.0.0+mc26.2` 模组；游戏启动后在 MCP 菜单启用一次（选择会保存）
- Minecraft 保持**窗口模式**（Flashback 不支持全屏导出）

游戏启动一次后保持运行，之后每次导出只运行 CLI，不需要重启游戏：

```powershell
node scripts/export-mp4.mjs --replay acceptance-trim-26.2-0-6000.zip `
  --output exports/out.mp4 --width 1920 --height 1080 --fps 60 --audio --no-gui --overwrite
node scripts/export-mp4.mjs --help
```

不带 `--from-tick` / `--to-tick` 时使用 editor state 里场景的 `exportStartTicks..exportEndTicks`；
`--no-wait` 只启动渲染立即返回；默认轮询 `status` 直到完成并确认输出文件存在。
实测 77.85 秒、1920×1080@60fps、H.264 + MP3 导出约 196.9 MB。

### 交互向导（自动启动游戏）

直接双击仓库根目录的 `export-mp4.cmd`，或在终端运行：

```powershell
node scripts/export-wizard.mjs
```

向导会列出实例里的所有录像（时长、大小、CAMERA 关键帧、已存的导出范围），让你：

1. 输入序号选择录像
2. 输入时间范围：直接用 tick（如 `1211`），或 `1:30`（分:秒）、`1:02:03`（时:分:秒）、`30s`（秒）
3. 设置输出路径（默认在 `exports/`；文件已存在时会询问是否覆盖）
4. 若游戏未运行，自动通过已安装的 PCL 系列启动器点击启动，等待 FlashbackMCP bridge 就绪
5. 自动打开回放、按指定时间范围调用 Flashback 渲染，轮询到完成后汇报 MP4 路径

默认以 1920×1080@60fps、H.264、带音频、隐藏 HUD 导出；可用 `--width 1280 --height 720 --fps 30` 等参数修改，或 `--dry-run` 只查看计划不启动游戏。
导出的范围是 tick 半开区间 `[start, end)`。向导首次自动启动约需 1–2 分钟；游戏保持运行后，后续导出只需几秒到几分钟的渲染时间，不要每次关游戏。

**自动启动兼容的启动器**（同一台机器装了多个时默认用 Living Fork；其他机器会自动探测 `.minecraft` 同级目录下可用的这几种）：

- `PCL-Living-Fork-*.exe`（本机 1.6.2，原生 UI 按钮调用）
- `Plain Craft Launcher 2.exe`（官方 PCL，实测 2.13.1.1）
- `PCL2_CE_Release_x64.exe`（PCL2 CE，实测 2.15.0.0）

也可以显式指定：

```powershell
node scripts/export-wizard.mjs --pcl-path "D:\mc\Plain Craft Launcher 2.exe"
node scripts/export-wizard.mjs --pcl-path "D:\mc\PCL2_CE_Release_x64.exe"
```

自动启动要求启动器当前选中的实例名与向导的 `--game-dir` 目录名一致（默认 `26.2-Fabric_0.19.3`）；不一致会报错提示先选择一次。实例必须有 Flashback + FlashbackMCP 并开启过 MCP。

**用启动器导出的启动脚本（任何启动器）**：如果启动器支持“导出启动脚本”，可以直接把生成的 `.bat` / `.cmd` 交给向导，不依赖 PCL 界面自动化：

```powershell
node scripts/export-wizard.mjs --launch-script "C:\Users\you\Desktop\启动 26.2-Fabric_0.19.3.bat"
```

已用 PCL 导出的 `启动 26.2-Fabric_0.19.3.bat` 实测：脚本启动 26.2 成功，bridge 随后到达 `state=menu`。当前这份已换成离线用户名 `test` 的版本（dummy token，无真实凭据），可以安全用于本机自动化；但它仍包含本机绝对路径和 Java 路径，不能直接拿到别的电脑使用，别人应在自己的启动器里导出一份。
注意：这类脚本通常内嵌账号 `accessToken`（凭据），不要发给别人、不要提交到仓库；令牌过期后从启动器重新导出即可。向导也能通过环境变量 `MC_REPLAY_LAUNCH_SCRIPT` 读取脚本路径。

### 自包含便携包（本机已构建）

想从零重建便携包（自动下载 MC 26.2 + Fabric + Java 25 + 必需模组），双击根目录的 `setup-portable.cmd`，或运行：

```powershell
node scripts/setup-portable.mjs
node scripts/setup-portable.mjs --target-dir "D:\some\dir\mc-replay-portable"
```

脚本会从 BMCLAPI / MC光速镜像源下载 26.2 版本、138 个 libraries、5059 个 assets、Java 25 运行时，并从 Modrinth/GitHub 下载 6 个必需模组，生成合并后的 Fabric 版本 JSON、默认 `options.txt`/Flashback 配置、已启用 bridge 的 `config/flashback-mcp.json` 与纯相对路径的 `launch-offline.cmd`。默认目标是仓库同级的 `..\mc-replay-portable`；`--target-dir` 可改；`--no-java` 可跳过运行时（之后需用 `--java` 指定 Java）。下载可断点续跑（已有且哈希匹配的文件跳过），全程校验 SHA1。
安装后把回放 `.zip` 放进 `<目标>\\.minecraft\\versions\\26.2-Fabric_0.19.3\\flashback\\replays\\`，再用向导 `--game-dir <版本目录>` 即可。

本机已在仓库外构建了一个可整体移动的离线包：`D:\DSH\mc-replay-portable\`（约 1.28 GB，**不提交 git**）。
目录内自带 Java 25 运行时、独立 `.minecraft`、Fabric 0.19.3、138 个 libraries、5059 个 assets（共约 462 MB）以及 mods/config 和示例回放；下载自 BMCLAPI / BMCLAPI 兼容的国内镜像 **MC光速镜像源**，client / libraries / assets 的 SHA1 全部校验通过。

版本目录里的 `launch-offline.cmd` 使用纯相对路径定位游戏、libraries、assets、natives 和自带 Java，**不含本机绝对路径**，可以传 Java 覆盖：

```powershell
node scripts/export-wizard.mjs --game-dir "D:\DSH\mc-replay-portable\.minecraft\versions\26.2-Fabric_0.19.3"
node scripts/export-wizard.mjs --game-dir "D:\DSH\mc-replay-portable\.minecraft\versions\26.2-Fabric_0.19.3" --java "C:\path\to\java.exe"
```

向导发现版本目录有 `launch-offline.cmd` 时会自动使用它，不再走 PCL 界面自动化。
便携包已裁到 **6 个启用模组**（Flashback、FlashbackMCP、Fabric API、chesttracker、YACL、nuit；其余 94 个在 `disabled-mods\`）。前两者是渲染/bridge，chesttracker + YACL 提供回放用到的 `whereisit:criteria_supplier` registry，nuit 提供 `nuit:skybox_type` registry；缺任一会报 `Missing registry`。Essential（离线更新弹窗）、Xaero（打开回放触发 `Registry is not frozen yet!`）以及其余 QoL/性能模组都已禁用；`options.txt` 用 OpenGL 后端。实测最小 6 模组下向导自动启动 → 打开回放 → 导出短 MP4（**697,319 字节**）成功。
详情、下载来源与校验结果见 `D:\DSH\mc-replay-portable\README.md`；构建脚本与元数据在包内 `.setup\`。

> 环境提醒：本机 Minecraft 26.2 默认 Vulkan 后端时，Sodium 的 Vulkan 渲染路径会让 Flashback 导出崩溃
> （`Cannot wait on a fence for the current submit`）；在 `options.txt` 把
> `preferredGraphicsBackend` 改为 `"opengl"` 后导出正常（旧配置已备份为 `options.txt.backup-20261217-vulkan`）。

## Roadmap

- [x] Flashback 动作级解析 + 完整性校验
- [x] chunk 对齐无损裁剪（含 marker 重映射）
- [x] Web 面板：时间轴拖选 / 预演 / 导出
- [x] marker 增删改（写前 .agent-backup 快照 + 写后重解析验证，支持原地编辑与回退）
- [x] 拖拽导入 Flashback `.zip` 到面板（uri-list 解析真实磁盘路径，不复制文件）
- [x] 多段拼接：删中间段/多区间重排（chunk verbatim 搬运 + 缓存池保留 + marker 重映射；跨录像合并需协议栈，暂不支持）
- [x] 摄像头关键帧（camera 定点 / camera_orbit 环绕 / track_entity 跟拍 / freeze 定格；fov/tickrate/time 等其余类型待源码确认）
- [x] 方块构成解析（`mc_replay_blocks`：解码 level_chunk_caches 区块包 → 逐区块方块直方图；按协议选择 MC 26.1 / 26.2 / 26.3 映射表，表外 state id 显示为 unknown_state_N）
- [x] 聊天与玩家列表事件（`mc_replay_events`：MC 26.1–26.3 的 `system_chat` NBT、签名 `player_chat`、`player_info` ADD_PLAYER 与 `player_remove`，带 tick 过滤与分页）
- [ ] 摄像头实时预览（FlashbackMCP bridge 已安装可用，插件侧截图接入待做）
- [x] MP4 导出编排（`mc_replay_export`：导出计划、读取 Flashback 配置、安全写入 scene 导出范围）
- [x] MP4 实际编码自动化（`scripts/export-mp4.mjs` + FlashbackMCP bridge：游戏开一次常驻，CLI 一键渲染并等待完成）
- [ ] 更多协议级解析（聊天文本、实体列表等字段级内容）

## License

MIT
