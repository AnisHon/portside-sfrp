export interface PortsideDesktopBridge {
  platform: string;
  startNativeDrag: (localFilePath: string) => void;
  readClipboardFilePaths: () => Promise<string[]>;
  writeClipboardFilePaths: (localFilePaths: string[]) => Promise<void>;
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
    };
  };

  contextBridge.exposeInMainWorld('portsideDesktop', {
    platform: process.platform,
    startNativeDrag: (localFilePath: string) => ipcRenderer.send('portside:start-drag', localFilePath),
    readClipboardFilePaths: () =>
      ipcRenderer.invoke('portside:read-clipboard-uris') as Promise<string[]>,
    writeClipboardFilePaths: (localFilePaths: string[]) =>
      ipcRenderer.invoke('portside:write-clipboard-uris', localFilePaths) as Promise<void>,
  });
} catch {
  // Running in browser preview without Electron preload
}
