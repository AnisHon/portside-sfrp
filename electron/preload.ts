export interface PortsideDesktopBridge {
  platform: string;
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
    platform: process.platform,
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
