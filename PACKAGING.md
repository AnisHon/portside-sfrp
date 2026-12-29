# Portside SFTP 跨平台桌面打包指南（macOS / Linux AppImage / Windows .exe）

本项目基于 **Electron + Express + SSH2/SFTP**，可直接将前端与本地 SSH2/SFTP 后端整体打包为跨平台桌面应用，无需额外安装 Node.js 或配置外部运行环境。

## 1. 环境准备

使用 Node.js 22 和 pnpm 10，在仓库根目录安装锁定版本的依赖。

```bash
pnpm install --frozen-lockfile
```

## 2. 按平台打包命令

### Linux 通用可执行程序（AppImage，无需 deb / rpm）

```bash
pnpm run pack:linux
```

- x86_64 构建产物为 `release/Portside-SFTP-<版本>-linux-x86_64.AppImage`。
- 运行方式：
  ```bash
  chmod +x release/Portside-SFTP-*.AppImage
  ./release/Portside-SFTP-*.AppImage
  ```
- 兼容 Ubuntu、Debian、Fedora、Arch、openSUSE 等主流桌面发行版，可直接与 Dolphin / Nautilus 双向拖拽和跨应用复制粘贴。

#### Wayland 和 X11

默认由 Electron 根据桌面会话选择显示后端。在 KDE Wayland 中可以直接启动。需要排查显示问题时，可为单次启动指定后端。

```bash
./release/Portside-SFTP-*.AppImage --ozone-platform=wayland
./release/Portside-SFTP-*.AppImage --ozone-platform=x11
```

应用图标源文件为 `public/icon.png`。手动创建桌面入口时，请使用文件名 `com.portside.sftp.desktop` 以匹配 Wayland 应用 ID，并将 `Icon` 设为图标的绝对路径。

### macOS（.dmg，支持 Apple Silicon & Intel）

> 建议在 macOS 机器上执行以获得完整的 `.dmg` 镜像封装与签名支持。

```bash
npm run pack:mac
```

本地构建生成 `release/Portside-SFTP-<版本>-mac-<架构>.dmg`。GitHub Actions 在上传时会标明芯片类型。

- M 系列 Mac 选择 `Apple-Silicon-arm64`。
- Intel Mac 选择 `Intel-x64`。

在「设置 → 性能诊断」查看运行架构及 Rosetta 状态。复现卡顿后可刷新并复制报告。耗时单位为毫秒，`settingsMount` 包括模块加载和窗口创建，终点为设置组件首次挂载后的 React effect，不代表系统完成绘制的时刻。

### Windows（安装版 .exe + 免安装便携版 .exe）

```bash
npm run pack:win
```

- 输出文件：
  - `release/Portside-SFTP-<版本>-win-x64-setup.exe`（标准图形化安装向导）
  - `release/Portside-SFTP-<版本>-win-x64-portable.exe`（单文件绿色免安装版，双击即用）
- 注：在 Linux/macOS 上交叉打包 Windows `.exe` 时，若需自定义图标和 PE 元数据，安装 `wine` 即可；在 Windows 本机执行则开箱即用。

## 3. 单独验证打包产物（不生成安装包）

```bash
npm run build
npm run build:desktop
```

上述命令会分别生成：
- `dist/` — 前端生产静态资源
- `dist-electron/server.cjs` — 打包后的 Express + SSH2/SFTP 后端引擎
- `dist-electron/main.cjs` & `dist-electron/preload.cjs` — Electron 桌面主进程与预加载桥接脚本

## 4. GitHub Actions

- 在 Actions 中选择 **Build and Release Electron → Run workflow**。按平台和架构筛选，ARM64 当前只支持 macOS。测试时可用 `fast` 降低 Windows 和 macOS 压缩等级，取消 `portable` 跳过 Windows 便携版，或开启 `mac_zip` 额外生成 ZIP。手动运行只上传构建产物。
- 主分支的锁文件、补丁或打包配置变化时，工作流仅为 x64 预热依赖和 Electron 缓存，避免与正式发布争用 macOS ARM64 运行器。缓存未命中时用 `--dir` 生成未封装应用，跳过安装包制作。若同时推送标签，首次发布可能早于预热完成。
- 推送与 `package.json` 版本匹配的标签（例如 `v1.5.0`）后，工作流会核对一个 AppImage、两个 EXE 和两个 DMG，生成 `SHA256SUMS` 并发布。各平台的打包耗时和文件大小可在运行摘要中查看。

### macOS ARM64 排队失败

若 GitHub 注释显示运行器容量不足且任务未分配，在标签对应的 Actions 页面选择 Re-run failed jobs。确认 Linux AppImage、Windows 安装版与便携版、两种架构的 DMG 和 SHA256SUMS 均已发布。仅有 Git 标签不能视为发布成功。

## v1.7 桌面存储与发布

独立后端默认监听 `127.0.0.1`。桌面端在随机端口运行，通过父子进程 IPC 初始化会话。直接在浏览器访问桌面后端会返回 403。开发时使用 `pnpm run dev` 启动独立后端。

工作区和主窗口位置保存在 Electron 用户数据目录的 `workspace.json` 和 `bounds.json`。在常规设置关闭工作区恢复后，重新启动时使用默认目录和布局。桌面事件日志 `desktop.log` 达到 512 KiB 后轮换，保留一份旧日志。日志只记录时间、事件类型和数字状态码。

### 凭据兼容性

- 系统钥匙串可用时，桌面端用 Electron safeStorage 封装新密钥。已有文件密钥须在启动提示中确认迁移。新密钥通过解密回读校验后才替换原文件。若仍与独立后端或旧版共用凭据，选择保留文件密钥。
- 已封装密钥依赖原系统账户的钥匙串。钥匙串暂时不可用时先解锁，不要删除 `.vault.key`。既有 `PORTSIDE_VAULT_KEY` 配置仍优先使用。Linux 无可用密钥服务时沿用文件密钥。
- 连接 JSON 仅导出名称、主机、端口、用户名、认证类型、初始路径、分组和收藏。导入时按名称、主机、端口和用户名跳过重复项。重新配置凭据、私钥路径、跳板和代理转发后再连接。

### 签名、公证与更新

默认关闭自动检查。启用后，应用启动时检查 GitHub Releases，用户同意下载后在退出时安装。Windows 便携版不启用此功能。

| 目标 | 更新依赖的产物 |
| --- | --- |
| Linux x64 | AppImage 和 `latest-linux.yml` |
| Windows x64 安装版 | 已签名的 NSIS 安装包、`latest.yml` 和可用的 blockmap |
| macOS | 已签名并公证的应用、对应架构的 ZIP 及 `latest-arm64-mac.yml` 或 `latest-x64-mac.yml` |

在 GitHub Actions 的 Secrets 配置 `MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID`。将仓库变量 `SIGNED_RELEASES` 设为 `true` 后，版本标签构建会要求签名，并在 macOS 上启用公证。缺少必要凭据时构建失败。未启用时仍生成普通安装包，Windows 和 macOS 不发布更新清单。

发布前在各目标系统从旧版升级，核对签名、架构、重启和偏好保留情况。macOS 使用 `spctl --assess --type execute --verbose` 检查应用，Windows 使用 `Get-AuthenticodeSignature` 检查安装包。不要在生成更新清单后手动重命名 ZIP 或安装包。
