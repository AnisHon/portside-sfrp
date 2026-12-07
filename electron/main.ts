/**
 * Portside SFTP — Electron Main Process (macOS, Linux AppImage, Windows .exe)
 * Starts the bundled Node/Express + SSH2/SFTP backend on an ephemeral loopback port
 * and opens a native desktop window with Finder / Dolphin / Explorer drag, clipboard,
 * native macOS lifecycle (Dock reopen + Menu + clean quit), and swipe gesture hooks.
 */

import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

interface ElectronBrowserWindow {
  loadURL: (url: string) => Promise<void>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  isDestroyed: () => boolean;
  isMinimized: () => boolean;
  restore: () => void;
  show: () => void;
  focus: () => void;
  webContents: {
    setWindowOpenHandler: (fn: (details: { url: string }) => { action: string }) => void;
    send: (channel: string, ...args: unknown[]) => void;
  };
}

// Electron is provided at desktop runtime when packaged via electron-builder
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electron = require('electron') as {
  app: {
    name: string;
    isPackaged: boolean;
    getAppPath: () => string;
    whenReady: () => Promise<void>;
    quit: () => void;
    exit: (exitCode?: number) => void;
    on: (event: string, cb: (...args: unknown[]) => void) => void;
  };
  BrowserWindow: {
    new (opts: Record<string, unknown>): ElectronBrowserWindow;
    getAllWindows: () => ElectronBrowserWindow[];
  };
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
  shell: {
    openExternal: (url: string) => Promise<void>;
  };
};

const { app, BrowserWindow, Menu, clipboard, ipcMain, shell } = electron;

let serverProcess: ChildProcess | null = null;
let backendUrl: string | null = null;
let backendStartPromise: Promise<string> | null = null;
let mainWindow: ElectronBrowserWindow | null = null;
let creatingWindowPromise: Promise<void> | null = null;
let isQuitting = false;

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3000;
      srv.close(() => resolve(port));
    });
  });
}

function waitForBackend(url: string, timeoutMs = 15000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(`${url}/api/system`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        reject(new Error('Portside SFTP 后端启动超时'));
      } else {
        setTimeout(attempt, 180);
      }
    };
    attempt();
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
    const port = await findFreePort();
    const appRoot = app.getAppPath();
    const serverScript = path.join(appRoot, 'dist-electron', 'server.cjs');
    const distDir = path.join(appRoot, 'dist');

    const child = fork(serverScript, [], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        PORTSIDE_DIST_DIR: distDir,
      },
      stdio: 'inherit',
    });

    serverProcess = child;
    child.once('exit', () => {
      if (serverProcess === child) {
        serverProcess = null;
        backendUrl = null;
      }
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForBackend(baseUrl);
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
    const url = await ensureEmbeddedBackend();
    const win = new BrowserWindow({
      width: 1360,
      height: 860,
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

    win.webContents.setWindowOpenHandler(({ url: externalUrl }) => {
      if (externalUrl.startsWith('https://') || externalUrl.startsWith('http://')) {
        void shell.openExternal(externalUrl);
      }
      return { action: 'deny' };
    });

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
  setupApplicationMenu();
  await openOrFocusMainWindow();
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
