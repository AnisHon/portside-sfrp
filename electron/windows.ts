import path from 'node:path';
import { type BrowserWindow, shell } from 'electron';
import { windowSizes, type WindowKind } from '../src/shared/windows';

export const windowIcon = path.join(__dirname, '..', 'dist', 'icon.png');

export function installWindows(main: BrowserWindow) {
  const children = new Map<string, BrowserWindow>();
  const external = (url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' } as const;
  };

  main.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const match = /^portside-(\w+)-[a-f0-9-]+$/.exec(frameName);
    if (url !== 'about:blank' || !match || !Object.hasOwn(windowSizes, match[1])) return external(url);
    const kind = match[1] as WindowKind;
    const [width, height] = windowSizes[kind];
    const modal = kind !== 'preview' && kind !== 'quickLook';
    const parent = [...children.values()].reverse().find(child => child.isFocused()) ?? main;
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        icon: windowIcon,
        width, height, useContentSize: true, frame: true, autoHideMenuBar: true,
        minWidth: Math.min(width, 480), minHeight: Math.min(height, 300),
        ...(modal ? { parent, modal: true, minimizable: false } : {}),
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      },
    };
  });

  main.webContents.on('did-create-window', (child, { frameName }) => {
    children.set(frameName, child);
    child.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'F5' || ((input.meta || input.control) && input.key.toLowerCase() === 'r')) {
        event.preventDefault();
      }
    });
    child.webContents.setWindowOpenHandler(({ url }) => external(url));
    child.webContents.on('will-navigate', event => event.preventDefault());
    child.once('closed', () => {
      children.delete(frameName);
      if (!main.isDestroyed() && !main.webContents.isDestroyed()) main.webContents.send('portside:closed', frameName);
    });
  });

  main.webContents.ipc.on('portside:focus', (_event, name: string) => {
    const child = children.get(name);
    if (!child || child.isDestroyed()) return;
    if (child.isMinimized()) child.restore();
    child.show();
    child.focus();
  });
  const closeAll = () => {
    for (const child of children.values()) if (!child.isDestroyed()) child.destroy();
    children.clear();
  };
  main.webContents.on('render-process-gone', closeAll);
  main.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) closeAll();
  });
  main.once('closed', closeAll);
}
