import { app, BrowserWindow, dialog, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { getFileOpenPreferences, saveFileOpenPreferences } from '../server/preferences';
import type { FileOpenPreferences } from '../src/shared/types';

function writableDirectory(directory: string) {
  try {
    fs.accessSync(directory, fs.constants.W_OK);
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

export function installDownloads(main: BrowserWindow) {
  const { ipc, session } = main.webContents;
  const systemFolder = app.getPath('downloads');
  let selected: string | undefined;
  ipc.handle('portside:download-folder', () => systemFolder);
  ipc.handle('portside:choose-folder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() ?? main, {
      defaultPath: selected || getFileOpenPreferences().downloadDirectory || systemFolder,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return null;
    selected = filePaths[0];
    return selected;
  });
  ipc.handle('portside:save-preferences', (_event, prefs: FileOpenPreferences) => {
    const folder = prefs.downloadDirectory;
    if (folder && folder !== getFileOpenPreferences().downloadDirectory) {
      if (folder !== selected || !writableDirectory(folder)) throw new Error('Invalid download directory');
    }
    const saved = saveFileOpenPreferences(prefs);
    selected = undefined;
    return saved;
  });

  // All app downloads, including ZIP blobs and archive members, use this session.
  const pending = new Set<string>();
  const onDownload = (_event: Electron.Event, item: Electron.DownloadItem, source: Electron.WebContents) => {
    if (source !== main.webContents) return;
    const prefs = getFileOpenPreferences();
    const folder = prefs.downloadDirectory || systemFolder;
    const name = path.basename(item.getFilename().replaceAll('\\', '/'));
    if (!name || name === '.' || name === '..') return;
    const destination = path.join(folder, name);
    const available = writableDirectory(folder);
    const key = process.platform === 'linux' ? destination : destination.toLowerCase();
    // Native Save As also handles conflicts and unavailable removable drives.
    const automatic = prefs.askDownloadLocation === false && available
      && !pending.has(key) && !fs.lstatSync(destination, { throwIfNoEntry: false });
    if (automatic) {
      pending.add(key);
      item.setSavePath(destination);
    } else {
      item.setSaveDialogOptions({ defaultPath: available ? destination : path.join(systemFolder, name) });
    }
    item.once('done', (_event, state) => {
      if (automatic) pending.delete(key);
      if (state === 'completed' && prefs.revealAfterDownload) shell.showItemInFolder(item.getSavePath());
    });
  };
  session.on('will-download', onDownload);
  main.once('closed', () => session.off('will-download', onDownload));
}
