import type { FileOpenPreferences } from '../src/shared/types';

export interface RuntimeInfo {
  updates: boolean;
  platform: string;
  arch: string;
  translated: boolean;
  version: string;
  electron: string;
  gpu?: string;
  processes: { type: string; workingSetMiB: number }[];
}

export interface PortsideDesktopBridge {
  workspace: () => Promise<unknown>;
  saveWorkspace: (state: unknown) => void;
  edit: (text: string) => Promise<string>;
  readEdit: (id: string) => Promise<string>;
  runtime: () => Promise<RuntimeInfo>;
  platform: string;
  defaultDownloadFolder: () => Promise<string>;
  chooseDownloadFolder: () => Promise<string | null>;
  savePreferences: (prefs: FileOpenPreferences) => Promise<FileOpenPreferences>;
  focusWindow: (name: string) => void;
  onWindowClosed: (callback: (name: string) => void) => () => void;
  startNativeDrag: (localFilePath: string) => void;
  readClipboardFilePaths: () => Promise<string[]>;
  writeClipboardFilePaths: (localFilePaths: string[]) => Promise<void>;
  onSwipeGesture: (callback: (direction: 'left' | 'right' | 'up' | 'down') => void) => () => void;
}

declare global {
  interface Window {
    portsideDesktop?: PortsideDesktopBridge;
  }
}

// Executed inside Electron preload context
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { contextBridge, ipcRenderer } = require('electron') as {
    contextBridge: { exposeInMainWorld: (key: string, api: PortsideDesktopBridge) => void };
    ipcRenderer: {
      send: (ch: string, ...args: unknown[]) => void;
      invoke: (ch: string, ...args: unknown[]) => Promise<unknown>;
      on: (ch: string, listener: (_event: unknown, ...args: unknown[]) => void) => void;
      removeListener: (ch: string, listener: (_event: unknown, ...args: unknown[]) => void) => void;
    };
  };

  contextBridge.exposeInMainWorld('portsideDesktop', {
    workspace: () => ipcRenderer.invoke('portside:workspace'),
    saveWorkspace: state => ipcRenderer.send('portside:save-workspace', state),
    edit: text => ipcRenderer.invoke('portside:edit', text) as Promise<string>,
    readEdit: id => ipcRenderer.invoke('portside:read-edit', id) as Promise<string>,
    platform: process.platform,
    runtime: () => ipcRenderer.invoke('portside:runtime') as Promise<RuntimeInfo>,
    defaultDownloadFolder: () => ipcRenderer.invoke('portside:download-folder') as Promise<string>,
    chooseDownloadFolder: () => ipcRenderer.invoke('portside:choose-folder') as Promise<string | null>,
    savePreferences: prefs => ipcRenderer.invoke('portside:save-preferences', prefs) as Promise<FileOpenPreferences>,
    focusWindow: name => ipcRenderer.send('portside:focus', name),
    onWindowClosed: callback => {
      const listener = (_event: unknown, name: unknown) => {
        if (typeof name === 'string') callback(name);
      };
      ipcRenderer.on('portside:closed', listener);
      return () => ipcRenderer.removeListener('portside:closed', listener);
    },
    startNativeDrag: (localFilePath: string) => ipcRenderer.send('portside:start-drag', localFilePath),
    readClipboardFilePaths: () =>
      ipcRenderer.invoke('portside:read-clipboard-uris') as Promise<string[]>,
    writeClipboardFilePaths: (localFilePaths: string[]) =>
      ipcRenderer.invoke('portside:write-clipboard-uris', localFilePaths) as Promise<void>,
    onSwipeGesture: (callback: (direction: 'left' | 'right' | 'up' | 'down') => void) => {
      const listener = (_event: unknown, dir: unknown) => {
        if (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down') {
          callback(dir);
        }
      };
      ipcRenderer.on('portside:swipe', listener);
      return () => {
        ipcRenderer.removeListener('portside:swipe', listener);
      };
    },
  });
} catch {
  // Running in browser preview without Electron preload
}
