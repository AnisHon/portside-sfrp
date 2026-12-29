import { app, screen, shell, type BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logEvent, readJson, saveJson } from './desktopState';

export function initialBounds() {
  const saved = readJson(path.join(app.getPath('userData'), 'bounds.json'));
  if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isSafeInteger)) {
    const area = screen.getDisplayMatching(saved).workArea;
    const width = Math.min(area.width, Math.max(960, saved.width));
    const height = Math.min(area.height, Math.max(620, saved.height));
    return { width, height, x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)), maximized: saved.maximized === true };
  }
  return { width: 1360, height: 860, maximized: false };
}

export function installDesktopTools(win: BrowserWindow) {
  const dir = app.getPath('userData');
  const workspace = path.join(dir, 'workspace.json');
  const drafts = new Map<string, string>();
  const ipc = win.webContents.ipc;
  ipc.handle('portside:workspace', () => readJson(workspace));
  ipc.on('portside:save-workspace', (_, state) => {
    if (!state || JSON.stringify(state).length > 512000) return;
    try { saveJson(workspace, state); } catch { /* Read-only user directory */ }
  });
  ipc.handle('portside:edit', async (_, content: string) => {
    if (typeof content !== 'string' || Buffer.byteLength(content) > 8 * 1024 * 1024) throw new Error('Invalid text');
    const id = crypto.randomUUID();
    const folder = fs.mkdtempSync(path.join(app.getPath('temp'), 'portside-edit-'));
    const file = path.join(folder, 'draft.txt');
    drafts.set(id, file);
    fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
    return id;
  });
  ipc.handle('portside:read-edit', (_, id: string) => {
    const file = drafts.get(id);
    if (!file) throw new Error('Unknown draft');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Invalid draft');
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  });
  win.on('close', () => {
    try { saveJson(path.join(dir, 'bounds.json'), { ...win.getNormalBounds(), maximized: win.isMaximized() }); } catch {}
  });
  win.once('closed', () => {
    for (const file of drafts.values()) {
      try { fs.unlinkSync(file); fs.rmdirSync(path.dirname(file)); } catch {}
    }
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('render-process-gone', (_, details) => logEvent(dir, 'renderer-exit', details.exitCode));
}
