import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { getSessionInfo, getSessionTerminalTarget, statPath } from '../sessionManager.ts';
import { getDefaultTerminalLauncher } from '../terminalLauncher.ts';
import { getFileOpenPreferences } from '../preferences.ts';
import { getErrorMessage } from './helpers.ts';

export function registerTerminalRoutes(app: express.Express): void {
  // External system terminal detection & "Open in Terminal" launcher (OpenSSH + local terminal emulator)
  app.get('/api/terminal/status', (_req, res) => {
    try {
      const prefs = getFileOpenPreferences();
      const status = getDefaultTerminalLauncher().detectTerminals(prefs.terminal);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/terminal/open', async (req, res) => {
    try {
      const { sessionId, path: rawPath, terminalId } = req.body as {
        sessionId?: string;
        path?: string;
        terminalId?: string;
      };
      const sid = String(sessionId || 'local').trim();
      const target = getSessionTerminalTarget(sid);
      if (!target) {
        return res.status(404).json({ error: '目标会话不存在，请先重新连接服务器' });
      }

      const sessionInfo = getSessionInfo(sid);
      let targetPath = typeof rawPath === 'string' && rawPath.trim()
        ? rawPath.trim()
        : sessionInfo?.homeDir || '/';

      if (/[\0\r\n]/.test(targetPath)) {
        return res.status(400).json({ error: '目标目录路径包含非法控制字符' });
      }

      if (target.type === 'local') {
        const resolved = path.resolve(targetPath);
        if (!fs.existsSync(resolved)) {
          return res.status(400).json({ error: `本地目录不存在：${resolved}` });
        }
        const st = fs.statSync(resolved);
        targetPath = st.isDirectory() ? resolved : path.dirname(resolved);
      } else {
        // If session is currently connected, resolve file paths to their parent directory
        try {
          const st = await statPath(sid, targetPath);
          if (st && st.kind === 'file') {
            targetPath = path.posix.dirname(st.path);
          } else if (st?.path) {
            targetPath = st.path;
          }
        } catch {
          // Allow launching SSH even if the SFTP channel is currently disconnected
        }
      }

      const prefs = getFileOpenPreferences();
      const overrideId =
        typeof terminalId === 'string' && terminalId.trim() ? terminalId.trim() : undefined;

      const result = await getDefaultTerminalLauncher().launch(
        { target, targetPath },
        prefs.terminal,
        overrideId
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });
}
