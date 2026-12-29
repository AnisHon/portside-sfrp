import { Readable } from 'node:stream';
import { inspect, stageFile } from '../transferFiles.ts';
import path from 'node:path';
import type express from 'express';
import { claimWriteGrant, runWithWriteGrant, strictCanonicalMutationPath } from '../safetyLock.ts';
import {
  chmodPath,
  createDirectory,
  createNewFile,
  deletePathRecursive,
  joinSessionPath,
  renamePath,
  saveFileContent,
} from '../sessionManager.ts';
import { sendRouteError, extractGrantToken } from './helpers.ts';

export function registerFileWriteRoutes(app: express.Express): void {
  app.post('/api/fs/mkdir', async (req, res) => {
    try {
      const { sessionId, parentPath, name } = req.body as {
        sessionId: string;
        parentPath: string;
        name: string;
      };
      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请输入有效的文件夹名称' });
      }
      const canonicalParent = strictCanonicalMutationPath(sessionId, parentPath);
      const target = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, canonicalParent, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'mkdir',
        sessionId,
        expectedPaths: [target],
      });
      await runWithWriteGrant(grant, () => createDirectory(sessionId, target));
      res.json({ ok: true, path: target });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/create-file', async (req, res) => {
    try {
      const { sessionId, parentPath, name, content } = req.body as {
        sessionId: string;
        parentPath: string;
        name: string;
        content?: string;
      };
      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请输入有效的文件名称' });
      }
      const canonicalParent = strictCanonicalMutationPath(sessionId, parentPath);
      const target = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, canonicalParent, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'create-file',
        sessionId,
        expectedPaths: [target],
      });
      await runWithWriteGrant(grant, () => createNewFile(sessionId, target, content ?? ''));
      res.json({ ok: true, path: target });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/write-text', async (req, res) => {
    try {
      const { sessionId, path: targetPath, content } = req.body as {
        sessionId: string;
        path: string;
        content: string;
      };
      if (!targetPath) return res.status(400).json({ error: '缺少文件路径' });
      const canonical = strictCanonicalMutationPath(sessionId, targetPath);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'write',
        sessionId,
        expectedPaths: [canonical],
      });
      await runWithWriteGrant(grant, async () => {
        if (sessionId === 'local') return saveFileContent(sessionId, canonical, content ?? '');
        const expected = req.body.expectedHash;
        if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) throw new Error('EDIT_CONFLICT');
        const current = await inspect(sessionId, canonical);
        if (!current || current.kind !== 'file') throw new Error('EDIT_CONFLICT');
        const bytes = Buffer.from(content, 'utf8');
        const abort = new AbortController();
        grant.onRevoke = () => abort.abort();
        await stageFile(sessionId, canonical, current, bytes.length, () => Readable.from([bytes]),
          abort.signal, () => {}, undefined, expected);
      });
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/rename', async (req, res) => {
    try {
      const { sessionId, oldPath, newName } = req.body as {
        sessionId: string;
        oldPath: string;
        newName: string;
      };
      const cleanName = String(newName || '').trim();
      if (!oldPath || !cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请提供有效的新名称' });
      }
      const canonicalOld = strictCanonicalMutationPath(sessionId, oldPath);
      const parentDir = sessionId === 'local' ? path.dirname(canonicalOld) : path.posix.dirname(canonicalOld);
      const nextPath = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, parentDir, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'rename',
        sessionId,
        expectedPaths: [canonicalOld],
        expectedDestinationPath: nextPath,
      });
      await runWithWriteGrant(grant, () => renamePath(sessionId, canonicalOld, nextPath));
      res.json({ ok: true, path: nextPath });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/delete', async (req, res) => {
    try {
      const { sessionId, paths } = req.body as { sessionId: string; paths: string[] };
      if (!Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: '未选择要删除的项目' });
      }
      const canonicalPaths = paths.map((p) => strictCanonicalMutationPath(sessionId, p));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'delete',
        sessionId,
        expectedPaths: canonicalPaths,
      });
      await runWithWriteGrant(grant, async () => {
        for (const p of canonicalPaths) {
          await deletePathRecursive(sessionId, p);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/chmod', async (req, res) => {
    try {
      const { sessionId, paths, mode, recursive } = req.body as {
        sessionId: string;
        paths: string[];
        mode: string | number;
        recursive?: boolean;
      };
      if (!Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: '未选择要修改权限的项目' });
      }
      const numericMode = typeof mode === 'string' ? parseInt(mode, 8) : mode;
      if (!Number.isInteger(numericMode) || numericMode < 0 || numericMode > 0o7777) {
        return res.status(400).json({ error: '无效的八进制权限值（例如 0755）' });
      }
      const canonicalPaths = paths.map((p) => strictCanonicalMutationPath(sessionId, p));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'chmod',
        sessionId,
        expectedPaths: canonicalPaths,
      });
      await runWithWriteGrant(grant, async () => {
        for (const p of canonicalPaths) {
          await chmodPath(sessionId, p, numericMode, Boolean(recursive));
        }
      });
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });
}
