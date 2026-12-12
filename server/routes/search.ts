import type express from 'express';
import {
  cancelSearchJob,
  clearCompletedSearches,
  getSearchResults,
  listSearches,
  registerSearchSseClient,
  startSearchJob,
} from '../searchManager.ts';
import { searchDirectory } from '../sessionManager.ts';
import { getErrorMessage } from './helpers.ts';

export function registerSearchRoutes(app: express.Express): void {
  app.get('/api/fs/search', async (req, res) => {
    const ac = new AbortController();
    req.on('close', () => ac.abort());
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const basePath = String(req.query.path || '/');
      const query = String(req.query.q || '');
      const includeHidden = req.query.hidden === '1' || req.query.hidden === 'true';
      const results = await searchDirectory(sessionId, basePath, query, includeHidden, 150, ac.signal);
      if (!res.writableEnded) {
        res.json({ results });
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  // Observable, cancellable recursive search jobs (SSE + REST)
  app.get('/api/search/events', (_req, res) => {
    registerSearchSseClient(res);
  });

  app.get('/api/search', (_req, res) => {
    res.json(listSearches());
  });

  app.post('/api/search/start', (req, res) => {
    try {
      const { sessionId, path: basePath, query, includeHidden } = req.body as {
        sessionId: string;
        path: string;
        query: string;
        includeHidden?: boolean;
      };
      if (!query || typeof query !== 'string' || !query.trim()) {
        return res.status(400).json({ error: '请输入搜索关键词' });
      }
      const job = startSearchJob({
        sessionId: String(sessionId || 'local'),
        basePath: String(basePath || '/'),
        query,
        includeHidden: Boolean(includeHidden),
      });
      res.json(job);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/search/:id/cancel', (req, res) => {
    const ok = cancelSearchJob(req.params.id);
    res.json({ ok });
  });

  app.post('/api/search/clear', (_req, res) => {
    clearCompletedSearches();
    res.json({ ok: true });
  });

  app.get('/api/search/:id/results', (req, res) => {
    const data = getSearchResults(req.params.id);
    if (!data) return res.status(404).json({ error: '搜索任务不存在' });
    res.json(data);
  });
}
