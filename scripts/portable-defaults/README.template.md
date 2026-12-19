# Minecraft 26.2 Fabric 便携导出包

自包含的 Minecraft 26.2 + Fabric 0.19.3 实例，用于 Flashback 回放导出 MP4。
整个目录可以移动；`launch-offline.cmd` 用相对路径定位游戏、libraries、assets 和自带 Java。

本目录根路径：`{{TARGET}}`
版本目录：`{{TARGET}}\.minecraft\versions\{{VERSION_ID}}`

## 内容

- `.minecraft\versions\{{VERSION_ID}}\`：启动脚本、版本 JSON/jar、natives、mods、config、options、Flashback 回放/编辑器状态
- `.minecraft\libraries\`：138 个库（含 Fabric）
- `.minecraft\assets\`：26.2 资源索引 + 5059 个资源对象
- `runtime\java-runtime-epsilon\`：Java 25 运行时（如果安装时用了 `--no-java` 则不存在）
- `exports\`：导出输出（Flashback 默认输出目录已指向这里）
- `.setup\`：安装元数据与校验记录

`config\flashback-mcp.json` 已由安装脚本启用（`enabled:true`，随机 64 位十六进制 token），
游戏启动后模组会写入 `~/.flashback-mcp/bridge.json`，向导/CLI 即可连接导出。

## 运行

默认使用目录内的 Java：

```powershell
& "{{TARGET}}\.minecraft\versions\{{VERSION_ID}}\launch-offline.cmd"
```

指定 Java（版本要求 Java 25）：

```powershell
& "{{TARGET}}\.minecraft\versions\{{VERSION_ID}}\launch-offline.cmd" "C:\path\to\java.exe"
# 或 -Java / 环境变量 MC_REPLAY_JAVA
```

脚本没有硬编码本机绝对路径：`GAME_DIR` 是脚本所在版本目录，`.minecraft` 是上两级，
classpath 全部相对 `.minecraft` 解析，natives/assets 在包内。

用户名是离线 `test`、UUID/accessToken 是占位值（无真实账号凭据）；打开回放、导出 MP4 不需要正版登录。
Realms / 玩家属性相关的 401 日志是占位 token 的正常现象，不影响离线回放与导出。

## Agent 使用

在 `mc-replay-tools` 插件目录运行；向导会自动发现版本目录里的 `launch-offline.cmd` 并自动启动：

```powershell
node scripts/export-wizard.mjs --game-dir "{{TARGET}}\.minecraft\versions\{{VERSION_ID}}"
```

如果 Java 不在默认位置，可以传绝对路径：

```powershell
node scripts/export-wizard.mjs --game-dir "{{TARGET}}\.minecraft\versions\{{VERSION_ID}}" --java "C:\path\to\java.exe"
```

游戏已启动后也可以直接用非交互 CLI（CLI 连接当前游戏的 bridge）：

```powershell
node scripts/export-mp4.mjs --replay <replay.zip> --output "{{TARGET}}\exports\out.mp4" --from-tick 1211 --to-tick 2768 --width 1920 --height 1080 --fps 60 --audio --no-gui
```

把回放 `.zip` 放到 `{{TARGET}}\.minecraft\versions\{{VERSION_ID}}\flashback\replays\`；已有 editor state 可放到同级的 `flashback\editor_states\`。

## 模组（6 个必要模组）

`mods\` 只包含打开/导出测试回放所需的最小集合，其余模组不会自动安装：

| 模组 | 原因 |
|---|---|
| Flashback 0.43.4 | 回放渲染/导出核心 |
| FlashbackMCP 1.0.0+mc26.2 | 导出 bridge |
| Fabric API 0.161.0+26.2 | Flashback 必要依赖 |
| Chest Tracker (Unofficial port) 2.8.3+26.2 | 提供回放用到的 `whereisit:criteria_supplier` registry |
| YetAnotherConfigLib 3.9.6+26.2 | chesttracker 依赖 |
| Nuit 1.0.0-beta.4+mc26.2 | 提供回放用到的 `nuit:skybox_type` registry |

本安装包不包含 Essential、Xaero、Sodium、voicechat、Jade、ViaFabricPlus 等模组。
如果换用其他回放时报 `Missing registry`，把对应模组放入 `mods\` 再试。

## 下载来源与校验

`setup-portable.mjs` 从国内镜像重新下载（2026-12-19 构建时）：

- 版本清单 / 26.2 JSON / Fabric 0.19.3 profile / asset index：BMCLAPI `bmclapi.bangbang93.com`（带 `bmclapi2` / 官方回退）
- client jar：BMCLAPI2 `bmclapi2.bangbang93.com`
- libraries、assets：BMCLAPI 兼容的国内镜像 **MC光速镜像源** `bsmirror.hkmc.online`（`mirror.hkmc.online` 备用；其 TLS 证书已过期，下载不校验 TLS 但逐个按 SHA1 校验）
- 6 个模组：Modrinth CDN，FlashbackMCP 来自 GitHub Release
- Java 25 运行时：Mojang 运行时清单和文件（`java-runtime-epsilon`，windows-x64）

> 来源标注：下载使用 BMCLAPI（bangbang93 的 Minecraft 启动器镜像）与 BMCLAPI 兼容的国内镜像 MC光速镜像源。Minecraft 客户端/资源、模组和 Java 运行时归各自原作者所有。

所有下载都按官方哈希校验：client / 138 个 libraries / 5059 个 assets / 6 个模组 / Java 运行时文件。
`options.txt` 已设置 `preferredGraphicsBackend:"opengl"`（本机 Vulkan + Sodium 导出会崩；本包也不含 Sodium）。
