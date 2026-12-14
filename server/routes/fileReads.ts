import type express from 'express';
import { watchDirectorySse } from '../dirWatcher.ts';
import { extractMediaMetadata } from '../mediaMetadata.ts';
import {
  getFileProperties,
  listDirectory,
  listSubdirectories,
  previewFile,
  previewFileChunk,
} from '../sessionManager.ts';
import { getErrorMessage } from './helpers.ts';

export function registerFileReadRoutes(app: express.Express): void {
  // Filesystem operations (unified for Local & SFTP sessions)
  app.get('/api/fs/watch', (req, res) => {
    const sessionId = String(req.query.sessionId || 'local');
    const dirPath = String(req.query.path || '/');
    watchDirectorySse(sessionId, dirPath, res);
  });

  app.get('/api/fs/list', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const dirPath = String(req.query.path || '/');
      const result = await listDirectory(sessionId, dirPath);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/subdirs', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const dirPath = String(req.query.path || '/');
      const prefix = typeof req.query.prefix === 'string' ? req.query.prefix : '';
      const rawLimit = Number(req.query.limit || 60);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 120) : 60;
      const result = await listSubdirectories(sessionId, dirPath, prefix, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/media-meta', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const meta = await extractMediaMetadata(sessionId, targetPath);
      res.json(meta);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/properties', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const includeHash = req.query.hash === '1' || req.query.hash === 'true';
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const props = await getFileProperties(sessionId, targetPath, includeHash);
      res.json(props);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/preview', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const rawMode = String(req.query.mode || 'auto');
      const confirmed = req.query.confirmed === '1' || req.query.confirmed === 'true';
      const allowedModes = ['auto', 'markdown', 'code', 'editor', 'image', 'media', 'office', 'pdf', 'archive', 'hex'] as const;
      const mode = (allowedModes.includes(rawMode as (typeof allowedModes)[number])
        ? rawMode
        : 'auto') as (typeof allowedModes)[number];
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const data = await previewFile(sessionId, targetPath, mode, confirmed, controller.signal);
      res.json(data);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/preview-chunk', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const rawMode = String(req.query.mode || 'text');
      const mode: 'text' | 'hex' = rawMode === 'hex' ? 'hex' : 'text';
      const offset = Number(req.query.offset ?? 0);
      const length = req.query.length ? Number(req.query.length) : undefined;
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      if (!Number.isFinite(offset) || offset < 0) {
        return res.status(400).json({ error: '无效的字节偏移量' });
      }
      const chunk = await previewFileChunk(sessionId, targetPath, mode, offset, length);
      res.json(chunk);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });
}
