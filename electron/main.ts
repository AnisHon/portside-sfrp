/**
 * Portside SFTP — Electron Main Process (macOS, Linux AppImage, Windows .exe)
 * Starts the bundled Node/Express + SSH2/SFTP backend on an ephemeral loopback port
 * and opens a native desktop window with Finder / Dolphin / Explorer drag & clipboard hooks.
 */

import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

// Electron is provided at desktop runtime when packaged via electron-builder
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electron = require('electron') as {
  app: {
    isPackaged: boolean;
    getAppPath: () => string;
    whenReady: () => Promise<void>;
    quit: () => void;
    on: (event: string, cb: (...args: unknown[]) => void) => void;
  };
  BrowserWindow: new (opts: Record<string, unknown>) => {
    loadURL: (url: string) => Promise<void>;
    on: (event: string, cb: () => void) => void;
    webContents: {
      setWindowOpenHandler: (fn: (details: { url: string }) => { action: string }) => void;
    };
  };
  clipboard: {
    read: (format: string) => string;
    writeBuffer: (format: string, buf: Buffer) => void;
  };
  ipcMain: {
    on: (channel: string, cb: (event: { sender: { startDrag: (opts: { file: string; icon: string }) => void } }, ...args: unknown[]) => void) => void;
    handle: (channel: string, cb: (_event: unknown, ...args: unknown[]) => unknown) => void;
  };
  shell: {
    openExternal: (url: string) => Promise<void>;
  };
};

const { app, BrowserWindow, clipboard, ipcMain, shell } = electron;

let serverProcess: ChildProcess | null = null;
let mainWindow: InstanceType<typeof BrowserWindow> | null = null;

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

async function startEmbeddedBackend(): Promise<string> {
  const port = await findFreePort();
  const appRoot = app.getAppPath();
  const serverScript = path.join(appRoot, 'dist-electron', 'server.cjs');
  const distDir = path.join(appRoot, 'dist');

  serverProcess = fork(serverScript, [], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      PORTSIDE_DIST_DIR: distDir,
    },
    stdio: 'inherit',
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForBackend(baseUrl);
  return baseUrl;
}

async function createMainWindow(serverUrl: string) {
  mainWindow = new BrowserWindow({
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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(serverUrl);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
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
  const url = await startEmbeddedBackend();
  await createMainWindow(url);
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});
