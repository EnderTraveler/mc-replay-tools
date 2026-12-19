<div align="center">

# ⏱️ Minecraft Portable Installer

**Download, verify and launch a self-contained Minecraft 26.2 + Fabric 0.19.3 environment in one step**

[![platform](https://img.shields.io/badge/platform-Windows_10%2F11_64bit-blue)]()
[![minecraft](https://img.shields.io/badge/Minecraft-26.2-brightgreen)]()
[![fabric](https://img.shields.io/badge/Fabric_Loader-0.19.3-orange)]()
[![java](https://img.shields.io/badge/Java-25-red)]()
[![license](https://img.shields.io/badge/license-MIT-informational)](LICENSE)

[中文](README.md)

</div>

---

## Quick start

### 1. Get the repository

```powershell
git clone https://github.com/EnderTraveler/mc-replay-tools.git
cd mc-replay-tools
```

Optionally install it as a DSH plugin:

```powershell
dsh plugin add <clone directory> --profile <your profile>
# restart DSH
```

DSH is not required for the installer: all you need is Node.js 18+ and Windows' built-in `curl.exe`.

### 2. Install the portable environment

Double-click `setup-portable.cmd` in the repository root, or run:

```powershell
node scripts/setup-portable.mjs
```

To choose the destination (recommended for the first run):

```powershell
node scripts/setup-portable.mjs --target-dir "D:\Games\mc-portable"
```

- Without `--target-dir`, the default is the sibling folder `..\mc-replay-portable`.
  For example, a clone at `D:\DSH\mc-replay-tools` installs to `D:\DSH\mc-replay-portable`.
- Download size is roughly 0.9 GB; the installed folder is about 1.3 GB. Depending on the network it takes a few to a dozen minutes.
- **It is resumable**: files that already exist with matching SHA1/size are skipped. Just run the same command again after an interruption.
- After installation the target has its own `README.md`, and the whole folder can be moved elsewhere.
- Add `--no-java` to skip the bundled Java runtime; you then need to pass your own Java 25 executable at launch (below).

### 3. Launch

Double-click `launch-offline.cmd` in the installed version folder, or run:

```powershell
& "D:\Games\mc-portable\.minecraft\versions\26.2-Fabric_0.19.3\launch-offline.cmd"
```

The script uses the bundled Java 25 runtime automatically and does not depend on system environment variables or a third-party launcher.

If you installed with `--no-java`, pass your Java 25 `.exe`:

```powershell
& "D:\Games\mc-portable\.minecraft\versions\26.2-Fabric_0.19.3\launch-offline.cmd" "C:\path\to\java.exe"
# or: -Java "C:\path\to\java.exe"
```

The default offline username is `test`; no real account credentials are included, and Microsoft login is not required. You can create a single-player world or join servers from the title screen.

## What the installer does

| Component | Details |
|---|---|
| Minecraft 26.2 | Version manifest, version JSON, client jar and asset index |
| Fabric Loader 0.19.3 | Merged into `26.2-Fabric_0.19.3.json` with `KnotClient` as main class |
| Libraries | 138 libraries (95 Windows classpath libraries plus other platform/runtime libraries) |
| Assets | 5059 asset objects, about 462 MiB |
| Java 25 runtime | `java-runtime-epsilon` 25.0.5.1, 411 files, about 101 MB, bundled in the target |
| Preset mods | 6 mods (currently Flashback 0.43.4, FlashbackMCP 1.0.0, Fabric API 0.161.0, chesttracker 2.8.3, YACL 3.9.6, nuit 1.0.0-beta.4) |
| Default config | `options.txt` (OpenGL backend), defaults under `config\`, enabled `config\flashback-mcp.json` |
| Launch scripts | `launch-offline.cmd` / `launch-offline.ps1`, resolving every path relative to the bundle |
| Metadata | `.setup\install-report.json`, `.setup\classpath-win.json`, etc. |

Resulting layout:

```
<target>\
├─ .minecraft\
│  ├─ libraries\                     # 138 libraries
│  ├─ assets\                        # 5059 asset objects + indexes\32.json
│  └─ versions\26.2-Fabric_0.19.3\
│     ├─ 26.2-Fabric_0.19.3.json
│     ├─ 26.2-Fabric_0.19.3.jar
│     ├─ launch-offline.cmd / .ps1
│     ├─ options.txt
│     ├─ config\
│     └─ mods\                       # 6 preset mods
├─ runtime\java-runtime-epsilon\     # bundled Java 25
├─ .setup\                           # install report, classpath and download records
└─ README.md
```

## Options

```powershell
node scripts/setup-portable.mjs --help
```

| Option | Meaning |
|---|---|
| `--target-dir <dir>` | Install into this directory; default is the sibling `..\mc-replay-portable` |
| `--no-java` | Skip the bundled Java 25 runtime; pass a Java 25 executable to `launch-offline.cmd` when launching |
| `--help` | Show help |

## Sources and verification

Everything is downloaded from public mirrors; no existing local `.minecraft` is needed.

- **BMCLAPI** (`bmclapi.bangbang93.com` / `bmclapi2.bangbang93.com`): version manifest, 26.2 JSON, Fabric profile, asset index and client jar
- **MC Light Speed Mirror** (`bsmirror.hkmc.online`, fallback `mirror.hkmc.online`): libraries and assets. Its TLS certificate is expired, so downloads skip certificate validation but verify every file by SHA1
- **Modrinth CDN** for 5 mods; **GitHub Release** for FlashbackMCP 1.0.0
- **Mojang** (`piston-meta.mojang.com` / `piston-data.mojang.com`): Java 25 runtime list/manifest and files (BMCLAPI as metadata fallback)

> Attribution: Minecraft client/assets, mods and the Java runtime belong to their respective authors. This repository only provides installation scripts and configuration and does not redistribute game files. Follow the Minecraft EULA and each mod's license.

Every downloaded file is hash-verified. Large files and mods use `curl.exe` on Windows; the 202 MB Flashback jar additionally supports 32 parallel 1 MiB ranges with retries.

## Tested

Verified in a fresh directory on the development machine (`D:\DSH\mc-replay-install-test`):

- Version metadata, client, 138 libraries, 5059 assets and 411 runtime files downloaded and verified; all 6 mods hash-verified.
- Installer exited 0 and wrote `install-report.json`: 138 libraries, 96 classpath entries (95 + client), 6 mods, asset index `5c8c41…`, Java `25.0.5.1-1`.
- The generated `launch-offline.cmd` launched successfully: the `Minecraft* 26.2` window appeared after about 23 seconds and the bridge reported `state=menu`.
- More compatibility notes: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

> Note: on this network Modrinth single-connection speed was around 30 KB/s. The 202 MB Flashback ranged download reached 150/193 chunks before one range timed out, so the final test seeded the local matching-SHA1 jar into the target `mods\`; all other files were downloaded fresh. Rerunning the installer skips already-verified files.

## FAQ

**`setup-portable.cmd` cannot find Node.js.**
Install Node.js 18+, or use the Node bundled with DSH. The wrapper searches `%USERPROFILE%\.dsh\dsh-runtimes\*\dependencies\node\bin\node.exe`, then falls back to `node` on PATH.

**The Flashback mod downloads slowly or times out.**
It is the largest single file (about 193 MiB), and Modrinth may be slow from some networks. Simply rerun the installer (verified files are skipped), or put an existing `Flashback-0.43.4-for-MC26.2.jar` with the same SHA1 into `<target>\.minecraft\versions\26.2-Fabric_0.19.3\mods\` before rerunning; the installer verifies and skips it. The expected hash is in `scripts/setup-portable.mjs` (the `MODS` table) and the test notes in `docs/COMPATIBILITY.md`.

**Launch fails after installing with `--no-java`.**
Pass a Java 25 executable: `launch-offline.cmd "C:\path\to\java.exe"` or `-Java`.

**Do I need a paid Minecraft account?**
The launch script uses offline username `test` with placeholder UUID/token; it contains no real credentials and does not require Microsoft login. Multiplayer servers still need to allow offline authentication or your own auth setup.

**Where is the default install folder?**
The sibling `..\mc-replay-portable` next to the repository. If the plugin is installed in a read-only place or the parent directory is not writable, use `--target-dir`.

## Project status

This README now follows the project's new direction: **downloading, verifying and launching a portable Minecraft 26.2 environment**.

The repository URL, `package.json` package name and plugin technical id are still `mc-replay-tools`; the old replay-related code and the more detailed compatibility notes remain in the repository for now and will be removed in a follow-up cleanup. The installer and launch scripts are the current entry points.

## License

[MIT](LICENSE)
