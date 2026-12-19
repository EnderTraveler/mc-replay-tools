<div align="center">

# ⏱️ Minecraft 便携安装器

**一键下载、校验并启动 Minecraft 26.2 + Fabric 0.19.3 便携环境**

[![platform](https://img.shields.io/badge/platform-Windows_10%2F11_64bit-blue)]()
[![minecraft](https://img.shields.io/badge/Minecraft-26.2-brightgreen)]()
[![fabric](https://img.shields.io/badge/Fabric_Loader-0.19.3-orange)]()
[![java](https://img.shields.io/badge/Java-25-red)]()
[![license](https://img.shields.io/badge/license-MIT-informational)](LICENSE)

[English](README.en.md)

</div>

---

## 快速开始

### 1. 获取代码

```powershell
git clone https://github.com/EnderTraveler/mc-replay-tools.git
cd mc-replay-tools
```

想把仓库当作 DSH 插件安装（可选）：

```powershell
dsh plugin add <clone 目录> --profile <你的 profile>
# 重启 DSH
```

不装 DSH 也可以：只要有 Node.js 18+ 和 Windows 自带的 `curl.exe` 就能运行安装脚本。

### 2. 一键安装

双击仓库根目录的 `setup-portable.cmd`，或者在仓库目录里运行：

```powershell
node scripts/setup-portable.mjs
```

装到指定目录（推荐第一次使用）：

```powershell
node scripts/setup-portable.mjs --target-dir "D:\Games\mc-portable"
```

- 不传 `--target-dir` 时，默认安装在仓库同级的 `..\mc-replay-portable`。
  例如仓库在 `D:\DSH\mc-replay-tools`，默认目标就是 `D:\DSH\mc-replay-portable`。
- 下载总量约 0.9 GB，装好占用约 1.3 GB；视网络情况需要几分钟到十几分钟。
- **可以断点续跑**：已经存在且 SHA1/大小校验通过的文件会跳过，直接重新运行同一条命令即可。
- 安装完目标目录里会有一份独立的 `README.md`，并且整个目录可以移动到别的位置。
- 不想下载 Java 运行时可以加 `--no-java`，但启动时需要自己指定 Java 25（见下一节）。

### 3. 启动游戏

安装完成后，双击目标目录版本文件夹里的 `launch-offline.cmd`，或者：

```powershell
& "D:\Games\mc-portable\.minecraft\versions\26.2-Fabric_0.19.3\launch-offline.cmd"
```

脚本会自动使用包内的 Java 25 运行时，不依赖本机环境变量或启动器。

如果用 `--no-java` 安装了包，启动时传入自己的 Java 25 `.exe`：

```powershell
& "D:\Games\mc-portable\.minecraft\versions\26.2-Fabric_0.19.3\launch-offline.cmd" "C:\path\to\java.exe"
# 也可以写 -Java "C:\path\to\java.exe"
```

默认使用离线用户名 `test`，不含任何正版账号凭据；启动不需要登录微软账号。进入游戏后可以正常创建单人世界或连接服务器。

## 安装器会做什么

| 内容 | 说明 |
|---|---|
| Minecraft 26.2 | 版本清单、版本 JSON、client jar、asset index |
| Fabric Loader 0.19.3 | 合并进 `26.2-Fabric_0.19.3.json`，主类切换为 KnotClient |
| Libraries | 138 个库（95 个 Windows classpath 库 + 其余平台/运行时库） |
| Assets | 5059 个资源对象，约 462 MiB |
| Java 25 运行时 | `java-runtime-epsilon` 25.0.5.1，411 个文件，约 101 MB，自带于包内 |
| 预设模组 | 6 个（当前为 Flashback 0.43.4、FlashbackMCP 1.0.0、Fabric API 0.161.0、chesttracker 2.8.3、YACL 3.9.6、nuit 1.0.0-beta.4） |
| 默认配置 | `options.txt`（OpenGL 后端）、`config\` 下的默认配置、`config\flashback-mcp.json`（已启用 bridge） |
| 启动脚本 | `launch-offline.cmd` / `launch-offline.ps1`：全部使用相对路径定位包内文件 |
| 元数据 | `.setup\install-report.json`、`.setup\classpath-win.json` 等校验/安装记录 |

安装完成后目标目录大致如下：

```
<目标目录>\
├─ .minecraft\
│  ├─ libraries\                     # 138 个库
│  ├─ assets\                        # 5059 个资源对象 + indexes\32.json
│  └─ versions\26.2-Fabric_0.19.3\
│     ├─ 26.2-Fabric_0.19.3.json     # 合并后的版本配置
│     ├─ 26.2-Fabric_0.19.3.jar      # client
│     ├─ launch-offline.cmd / .ps1   # 启动入口
│     ├─ options.txt
│     ├─ config\
│     └─ mods\                       # 6 个预设模组
├─ runtime\java-runtime-epsilon\     # 自带 Java 25
├─ .setup\                           # 安装报告、classpath、下载清单
└─ README.md
```

## 命令行参数

```powershell
node scripts/setup-portable.mjs --help
```

| 参数 | 作用 |
|---|---|
| `--target-dir <目录>` | 安装到指定目录；默认是仓库同级的 `..\mc-replay-portable` |
| `--no-java` | 不下载包内 Java 25 运行时；启动时用 `launch-offline.cmd <java.exe>` 指定 Java 25 |
| `--help` | 显示帮助 |

## 下载来源与校验

脚本从公开镜像重新下载，不依赖本机已有的 `.minecraft`：

- **BMCLAPI**（`bmclapi.bangbang93.com` / `bmclapi2.bangbang93.com`）：版本清单、26.2 版本 JSON、Fabric profile、asset index、client jar
- **MC光速镜像源**（`bsmirror.hkmc.online`，`mirror.hkmc.online` 备用）：libraries 和 assets（该镜像 TLS 证书已过期，脚本用不校验证书的方式下载，但逐文件按 SHA1 校验）
- **Modrinth CDN**：5 个模组；**GitHub Release**：FlashbackMCP 1.0.0
- **Mojang 官方**（`piston-meta.mojang.com` / `piston-data.mojang.com`）：Java 25 运行时清单与文件（BMCLAPI 作元数据备份）

> 来源标注：Minecraft 客户端/资源、模组和 Java 运行时归各自原作者所有；本仓库只提供安装脚本和配置，不分发游戏文件。请遵守 Minecraft 最终用户许可协议及模组作者的许可。

所有下载文件都按官方哈希校验；大文件/模组在 Windows 上用 `curl.exe` 下载，202 MB 的 Flashback 模组还支持 32 路 1 MiB 分块与重试。

## 实测记录

在本机全新目录 `D:\DSH\mc-replay-install-test` 上验证过：

- 元数据、client、138 libraries、5059 assets、411 个 Java 运行时文件全部下载并通过校验；6 个模组通过校验。
- 安装器正常退出 0，生成 `install-report.json`：138 libraries、96 个 classpath 项（95 + client）、6 个模组、asset index `5c8c41…`、Java `25.0.5.1-1`。
- 生成的 `launch-offline.cmd` 启动成功：约 23 秒出现 `Minecraft* 26.2` 窗口，bridge 状态为 `state=menu`。
- 详情和更多兼容性记录见 [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)。

> 说明：本机测试时 Modrinth 单连接下载只有约 30 KB/s，202 MB 的 Flashback 模组分块下载到 150/193 块后有一块超时，因此最终测试用本地已有的同 SHA1 模组放进目标 `mods\` 完成；其余文件均为全新下载。脚本本身支持重跑续传。

## 常见问题

**`setup-portable.cmd` 提示找不到 Node.js？**
安装 Node.js 18+，或者直接使用 DSH 自带 Node：脚本会在 `%USERPROFILE%\.dsh\dsh-runtimes\*\dependencies\node\bin\node.exe` 自动查找，也会尝试 PATH 中的 `node`。

**Flashback 模组下载很慢或超时？**
它是最大的单个文件（约 193 MiB），部分网络从 Modrinth 下载可能只有几十 KB/s。直接重新运行安装命令会跳过已通过校验的文件；也可以把已有的、SHA1 一致的 `Flashback-0.43.4-for-MC26.2.jar` 放进目标
`.minecraft\versions\26.2-Fabric_0.19.3\mods\` 后再运行安装器，安装器会校验并跳过它。预期 SHA1 可在 `scripts/setup-portable.mjs` 的 `MODS` 表中查到。

**用 `--no-java` 安装后游戏启动失败？**
启动时传入 Java 25 的路径：`launch-offline.cmd "C:\path\to\java.exe"`，或者使用 `-Java` 参数。

**需要正版账号吗？**
启动脚本使用离线用户名 `test` 和占位 UUID/token，不包含真实凭据，也不需要微软登录即可进入游戏。多人服务器仍需要该服务器允许离线登录或使用你自己的认证方式。

**`setup-portable.cmd` 的默认安装目录在哪里？**
仓库同级的 `..\mc-replay-portable`。如果插件被安装在只读目录，或父目录不可写，请用 `--target-dir` 指向你有写权限的目录。

## 项目状态

这个 README 已按新的项目方向重写：**专注 Minecraft 26.2 便携环境的下载、校验和启动**。

仓库地址、`package.json` 里的包名和插件技术 id 目前仍沿用 `mc-replay-tools`；旧的回放相关代码和更详细的兼容性记录暂时还在仓库里，会在后续清理中移除。当前版本仍以安装器和启动脚本为入口。

## License

[MIT](LICENSE)
