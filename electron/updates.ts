import { app, dialog } from 'electron';
import { getFileOpenPreferences } from '../server/preferences';
import { logEvent, readJson } from './desktopState';
import path from 'node:path';

export function updatesAvailable() {
  return app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE &&
    (process.platform === 'linux' ? !!process.env.APPIMAGE :
      readJson(path.join(app.getAppPath(), 'package.json'))?.signedUpdates === 'enabled');
}

export async function checkUpdates() {
  if (!updatesAvailable() || !getFileOpenPreferences().automaticUpdates) return;
  const failed = () => logEvent(app.getPath('userData'), 'update-error');
  try {
    const { autoUpdater } = await import('electron-updater');
    autoUpdater.logger = null;
    autoUpdater.on('error', failed);
    if (process.platform === 'darwin') autoUpdater.channel = 'latest-' + process.arch;
    autoUpdater.allowDowngrade = false;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    const zh = app.getLocale().startsWith('zh');
    autoUpdater.once('update-available', info => {
      void dialog.showMessageBox({
        type: 'info', title: 'Portside SFTP',
        message: zh ? `下载 ${info.version} 并在退出时安装？` : `Download ${info.version} and install on quit?`,
        buttons: zh ? ['稍后', '下载'] : ['Later', 'Download'], cancelId: 0, defaultId: 0,
      }).then(async result => {
        if (result.response !== 1) return;
        autoUpdater.autoInstallOnAppQuit = true;
        await autoUpdater.downloadUpdate();
      }).catch(failed);
    });
    await autoUpdater.checkForUpdates();
  } catch {
    failed();
  }
}
