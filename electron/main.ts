import { checkUpdates, updatesAvailable } from './updates';
import { installDownloads } from './downloads';
import { installWindows, windowIcon } from './windows';
/**
 * Portside SFTP — Electron Main Process (macOS, Linux AppImage, Windows .exe)
 * Starts the bundled Node/Express + SSH2/SFTP backend on an ephemeral loopback port
 * and opens a native desktop window with Finder / Dolphin / Explorer drag, clipboard,
 * native macOS lifecycle (Dock reopen + Menu + clean quit), and swipe gesture hooks.
 */

import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { dialog, safeStorage, session } from 'electron';
import crypto from 'node:crypto';
import os from 'node:os';
import { desktopKey, logEvent } from './desktopState';
import { initialBounds, installDesktopTools } from './desktopTools';
import path from 'node:path';

// Electron is provided at desktop runtime when packaged via electron-builder
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electron = require('electron') as {
  app: Electron.App;
  BrowserWindow: typeof Electron.BrowserWindow;
  Menu: {
    buildFromTemplate: (template: Record<string, unknown>[]) => unknown;
    setApplicationMenu: (menu: unknown) => void;
  };
  clipboard: {
    read: (format: string) => string;
    writeBuffer: (format: string, buf: Buffer) => void;
  };
  ipcMain: {
    on: (
      channel: string,
      cb: (event: { sender: { startDrag: (opts: { file: string; icon: string }) => void } }, ...args: unknown[]) => void
    ) => void;
    handle: (channel: string, cb: (_event: unknown, ...args: unknown[]) => unknown) => void;
  };
};

const { app, BrowserWindow, Menu, clipboard, ipcMain } = electron;

let serverProcess: ChildProcess | null = null;
let backendUrl: string | null = null;
let backendStartPromise: Promise<string> | null = null;
let mainWindow: Electron.BrowserWindow | null = null;
let creatingWindowPromise: Promise<void> | null = null;
let isQuitting = false;
const trustedWindows = new Set<number>();

function trustWindow(win: Electron.BrowserWindow) {
  const id = win.webContents.id;
  trustedWindows.add(id);
  win.once('closed', () => trustedWindows.delete(id));
}

function waitForBackend(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => fail(new Error('Backend startup timed out')), 15000);
    function cleanup() {
      clearTimeout(timeout);
      child.off('message', ready);
      child.off('exit', exited);
      child.off('error', fail);
    }
    function fail(error: Error) {
      cleanup();
      reject(error);
    }
    function exited() {
      fail(new Error('Backend exited before listening'));
    }
    function ready(message: { type?: string; port?: number }) {
      const port = message?.port;
      if (message?.type !== 'listening' || !port || !Number.isInteger(port) || port < 1 || port > 65535) return;
      cleanup();
      resolve(`http://127.0.0.1:${port}`);
    }
    child.on('message', ready);
    child.once('exit', exited);
    child.once('error', fail);
  });
}

function stopEmbeddedBackend(): void {
  const proc = serverProcess;
  serverProcess = null;
  backendUrl = null;
  backendStartPromise = null;
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGTERM');
    const forceTimer = setTimeout(() => {
      try {
        if (!proc.killed) proc.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }, 1500);
    forceTimer.unref();
  } catch {
    // Ignore
  }
}

async function ensureEmbeddedBackend(): Promise<string> {
  if (serverProcess && !serverProcess.killed && serverProcess.exitCode === null && backendUrl) {
    return backendUrl;
  }
  if (backendStartPromise) {
    return backendStartPromise;
  }

  backendStartPromise = (async () => {
    const appRoot = app.getAppPath();
    const serverScript = path.join(appRoot, 'dist-electron', 'server.cjs');
    const distDir = path.join(appRoot, 'dist');

    // Launch Services exposes a handler for SSH URLs, not a global shell preference.
    const sshApp = process.platform === 'darwin'
      ? await app.getApplicationInfoForProtocol('ssh://localhost').catch(() => null)
      : null;
    const vaultDir = path.join(os.homedir(), '.config', 'portside-sftp');
    const keyFile = path.join(vaultDir, '.vault.key');
    const customKey = (process.env.PORTSIDE_VAULT_KEY?.trim().length ?? 0) >= 8;
    let secure = !customKey && await safeStorage.isAsyncEncryptionAvailable() &&
      (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
    const legacy = path.join(vaultDir, '.keep-file-key');
    if (secure && fs.existsSync(keyFile) && !fs.readFileSync(keyFile, 'utf8').startsWith('os1:')) {
      if (fs.existsSync(legacy)) secure = false;
      else {
        const zh = app.getLocale().startsWith('zh');
        const answer = await dialog.showMessageBox({
          type: 'question',
          message: zh ? '使用系统钥匙串保护已有连接凭据？' : 'Protect saved credentials with the system keychain?',
          detail: zh ? '迁移后，旧版和独立后端将无法读取这些凭据。' :
            'Older versions and the standalone backend will no longer be able to read these credentials.',
          buttons: zh ? ['保留文件密钥', '迁移'] : ['Keep file key', 'Migrate'],
          defaultId: 0, cancelId: 0,
        });
        secure = answer.response === 1;
        if (!secure) fs.writeFileSync(legacy, '', { mode: 0o600 });
      }
    }
    const key = customKey ? undefined : await desktopKey(vaultDir, secure ? safeStorage : null);
    if (!secure && !customKey) logEvent(app.getPath('userData'), 'keychain-unavailable');
    const token = crypto.randomBytes(32).toString('hex');
    const child = fork(serverScript, [], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '0',
        PORTSIDE_EMBEDDED: '1',
        PORTSIDE_DIST_DIR: distDir,
        PORTSIDE_MACOS_SSH_APP: sshApp?.path,
      },
      stdio: 'inherit',
    });

    serverProcess = child;
    child.send({ token, key });
    child.once('exit', code => {
      logEvent(app.getPath('userData'), 'backend-exit', code ?? undefined);
      if (serverProcess === child) {
        serverProcess = null;
        backendUrl = null;
      }
    });

    const baseUrl = await waitForBackend(child);
    session.defaultSession.webRequest.onBeforeSendHeaders((details, done) => {
      if (new URL(details.url).origin === backendUrl && trustedWindows.has(details.webContentsId ?? -1)) {
        details.requestHeaders['X-Portside-Session'] = token;
      }
      done({ requestHeaders: details.requestHeaders });
    });
    backendUrl = baseUrl;
    return baseUrl;
  })().finally(() => {
    backendStartPromise = null;
  });

  return backendStartPromise;
}

async function openOrFocusMainWindow(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (creatingWindowPromise) {
    return creatingWindowPromise;
  }

  creatingWindowPromise = (async () => {
    const backend = ensureEmbeddedBackend();
    const { maximized, ...bounds } = initialBounds();
    const win = new BrowserWindow({
      show: false,
      icon: windowIcon,
      ...bounds,
      minWidth: 960,
      minHeight: 620,
      title: 'Portside SFTP',
      backgroundColor: '#F6F7F9',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    mainWindow = win;
    trustWindow(win);
    win.webContents.on('did-create-window', child => trustWindow(child));

    installDesktopTools(win);
    installWindows(win);
    installDownloads(win);

    // Forward macOS native trackpad swipe gesture ('left' | 'right' | 'up' | 'down')
    win.on('swipe', (_event, direction) => {
      if (!win.isDestroyed() && typeof direction === 'string') {
        win.webContents.send('portside:swipe', direction);
      }
    });

    // Forward Windows/Linux mouse Back/Forward buttons
    win.on('app-command', (_event, cmd) => {
      if (win.isDestroyed() || typeof cmd !== 'string') return;
      if (cmd === 'browser-backward') {
        win.webContents.send('portside:swipe', 'left');
      } else if (cmd === 'browser-forward') {
        win.webContents.send('portside:swipe', 'right');
      }
    });

    win.on('closed', () => {
      if (mainWindow === win) {
        mainWindow = null;
      }
    });

    const url = await backend;
    if (win.isDestroyed() || isQuitting) return;
    win.once('ready-to-show', () => {
      if (!win.isDestroyed() && !isQuitting) {
        if (maximized) win.maximize();
        win.show();
        logEvent(app.getPath('userData'), 'ready');
      }
    });
    await win.loadURL(url);
  })().finally(() => {
    creatingWindowPromise = null;
  });

  return creatingWindowPromise;
}

function setupApplicationMenu(): void {
  if (process.platform !== 'darwin') return;
  const template: Record<string, unknown>[] = [
    {
      label: app.name || 'Portside SFTP',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit Portside SFTP',
          accelerator: 'Command+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'New Window',
          accelerator: 'Command+N',
          click: () => {
            void openOrFocusMainWindow();
          },
        },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Native Finder / Dolphin / Explorer outbound file drag
ipcMain.on('portside:start-drag', (event, filePathArg) => {
  const filePath = String(filePathArg || '');
  if (!filePath || !fs.existsSync(filePath)) return;
  event.sender.startDrag({
    file: filePath,
    icon: '',
  });
});

// Cross-app URI list clipboard integration (Dolphin/Nautilus/Finder)
ipcMain.handle('portside:runtime', () => {
  return {
    updates: updatesAvailable(),
    platform: process.platform,
    arch: process.arch,
    translated: process.platform === 'darwin' && app.runningUnderARM64Translation,
    version: app.getVersion(),
    electron: process.versions.electron,
    gpu: app.getGPUFeatureStatus().gpu_compositing,
    processes: app.getAppMetrics().map(({ type, memory }) => ({
      type, workingSetMiB: Math.round(memory.workingSetSize / 1024),
    })),
  };
});

ipcMain.handle('portside:read-clipboard-uris', () => {
  try {
    const raw = clipboard.read('text/uri-list') || '';
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('file://'))
      .map((uri) => decodeURIComponent(uri.replace(/^file:\/\//, '')));
  } catch {
    return [];
  }
});

ipcMain.handle('portside:write-clipboard-uris', (_event, pathsArg) => {
  const list = Array.isArray(pathsArg) ? pathsArg.map(String) : [];
  if (list.length === 0) return;
  const uriList = list.map((p) => `file://${encodeURI(p)}`).join('\r\n') + '\r\n';
  clipboard.writeBuffer('text/uri-list', Buffer.from(uriList, 'utf8'));
});

app.whenReady().then(async () => {
  logEvent(app.getPath('userData'), 'start');
  setupApplicationMenu();
  await openOrFocusMainWindow();
  setTimeout(() => void checkUpdates(), 8000).unref();
}).catch(error => {
  if (isQuitting) return;
  dialog.showErrorBox('Portside SFTP', String(error));
  app.quit();
});

// macOS Dock icon click / Cmd+Tab reopen when all windows were closed
app.on('activate', () => {
  if (isQuitting) return;
  if (BrowserWindow.getAllWindows().length === 0) {
    void openOrFocusMainWindow();
  } else {
    void openOrFocusMainWindow();
  }
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') {
    // Keep embedded backend alive while app remains in Dock so reopening is instant,
    // or clean up immediately if quitting.
    if (isQuitting) {
      stopEmbeddedBackend();
    }
    return;
  }
  isQuitting = true;
  stopEmbeddedBackend();
  app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  stopEmbeddedBackend();
});

app.on('will-quit', () => {
  isQuitting = true;
  stopEmbeddedBackend();
});
