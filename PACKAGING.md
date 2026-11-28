# Portside SFTP 跨平台桌面打包指南（macOS / Linux AppImage / Windows .exe）

本项目基于 **Electron + Express + SSH2/SFTP**，可直接将前端与本地 SSH2/SFTP 后端整体打包为跨平台桌面应用，无需额外安装 Node.js 或配置外部运行环境。

## 1. 环境准备

- Node.js 20+（推荐 Node 22 LTS）
- 首次打包前安装桌面打包工具依赖（只需执行一次）：

```bash
npm install
npm install -D electron electron-builder
```

## 2. 按平台打包命令

### Linux 通用可执行程序（AppImage，无需 deb / rpm）

```bash
npm run pack:linux
```

- 输出文件：`release/Portside-SFTP-0.0.0-x64.AppImage`（或在 ARM64 机器上生成 `arm64.AppImage`）
- 运行方式：
  ```bash
  chmod +x release/Portside-SFTP-*.AppImage
  ./release/Portside-SFTP-*.AppImage
  ```
- 兼容 Ubuntu、Debian、Fedora、Arch、openSUSE 等主流桌面发行版，可直接与 Dolphin / Nautilus 双向拖拽和跨应用复制粘贴。

### macOS（.dmg / .zip，支持 Apple Silicon & Intel）

> 建议在 macOS 机器上执行以获得完整的 `.dmg` 镜像封装与签名支持。

```bash
npm run pack:mac
```

- 输出文件：`release/Portside SFTP-0.0.0-arm64.dmg`、`release/Portside SFTP-0.0.0-x64.dmg` 及对应 `.zip`。

### Windows（安装版 .exe + 免安装便携版 .exe）

```bash
npm run pack:win
```

- 输出文件：
  - `release/Portside-SFTP-0.0.0-x64-nsis.exe`（标准图形化安装向导）
  - `release/Portside-SFTP-0.0.0-x64-portable.exe`（单文件绿色免安装版，双击即用）
- 注：在 Linux/macOS 上交叉打包 Windows `.exe` 时，若需自定义图标和 PE 元数据，安装 `wine` 即可；在 Windows 本机执行则开箱即用。

## 3. 单独验证打包产物（不生成安装包）

```bash
npm run build
npm run build:desktop
```

上述命令会分别生成：
- `dist/` — 前端生产静态资源
- `dist-electron/server.mjs` — 打包后的 Express + SSH2/SFTP 后端引擎
- `dist-electron/main.cjs` & `dist-electron/preload.cjs` — Electron 桌面主进程与预加载桥接脚本
