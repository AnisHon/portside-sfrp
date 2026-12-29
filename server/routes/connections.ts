import { refreshQueuePreferences } from '../transferManager.ts';
import { getFileOpenPreferences, saveFileOpenPreferences } from '../preferences.ts';
import type express from 'express';
import { parseSshConfig } from '../sshConfigParser.ts';
import {
  importProfiles,
  deleteSavedConnection,
  listSavedConnections,
  saveConnection,
} from '../vault.ts';
import type { ConnectionPayload, FileOpenPreferences } from '../../src/shared/types.ts';
import { getErrorMessage } from './helpers.ts';

export function registerConnectionRoutes(app: express.Express): void {
  // Connection profiles (saved + ~/.ssh/config)
  app.get('/api/connections', (_req, res) => {
    try {
      const saved = listSavedConnections();
      const sshConfig = parseSshConfig();
      res.json({ saved, sshConfig });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/connections/import', (req, res) => {
    try {
      res.json(importProfiles(req.body));
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/connections', (req, res) => {
    try {
      const payload = req.body as ConnectionPayload;
      if (!payload?.host?.trim() || !payload?.username?.trim()) {
        return res.status(400).json({ error: '请填写主机地址和用户名' });
      }
      const saved = saveConnection(payload);
      res.json(saved);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.delete('/api/connections/:id', (req, res) => {
    const ok = deleteSavedConnection(req.params.id);
    if (!ok) return res.status(404).json({ error: '连接配置不存在' });
    res.json({ ok: true });
  });

  // User file-open preferences (persisted in ~/.config/portside-sftp/preferences.json)
  app.get('/api/preferences', (_req, res) => {
    try {
      res.json(getFileOpenPreferences());
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.put('/api/preferences', (req, res) => {
    try {
      // Only Electron's folder picker can change native download settings.
      const { downloadDirectory, askDownloadLocation, revealAfterDownload } = getFileOpenPreferences();
      const saved = saveFileOpenPreferences({
        ...req.body as FileOpenPreferences, downloadDirectory, askDownloadLocation, revealAfterDownload,
      });
      refreshQueuePreferences();
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });
}
