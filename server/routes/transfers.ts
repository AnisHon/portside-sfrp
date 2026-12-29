import fs from 'node:fs';
import { createUploadDirectory } from '../uploadStorage.ts';
import type express from 'express';
import multer from 'multer';
import {
  claimWriteGrant,
  hasValidPendingUploadGrant,
  releaseWriteGrant,
  strictCanonicalMutationPath,
} from '../safetyLock.ts';
import {
  cancelTransfer,
  clearCompletedTransfers,
  getTransferRetryMeta,
  listTransfers,
  registerTransferSseClient,
  resolveTransferConflict,
  retryTransfer,
  refreshQueuePreferences,
  restoreTransfers,
  setPaused,
  startCopyOrMoveJob,
  startUploadBatchJob,
} from '../transferManager.ts';
import type { ConflictAction } from '../../src/shared/types.ts';
import { sendRouteError, extractGrantToken } from './helpers.ts';

const upload = multer({
  dest: createUploadDirectory(),
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2GB per file
    files: 500,
  },
});

function requirePendingUploadGrant(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const token = req.header('x-portside-write-grant');
  if (!hasValidPendingUploadGrant(token)) {
    res.status(423).json({
      error: '硬性只读锁已开启：上传文件前必须先获得单次临时授权',
      code: 'WRITE_LOCKED',
    });
    return;
  }
  next();
}

export function registerTransferRoutes(app: express.Express): void {
  restoreTransfers();
  // Transfers: SSE stream, upload, copy/move, conflict resolution, cancel, retry
  app.get('/api/transfers/events', (_req, res) => {
    registerTransferSseClient(res);
  });

  app.get('/api/transfers', (_req, res) => {
    res.json(listTransfers());
  });

  app.post('/api/transfers/copy-move', (req, res) => {
    try {
      const { sourceSessionId, sourcePaths, targetSessionId, targetDir, mode, conflictPolicy } = req.body as {
        sourceSessionId: string;
        sourcePaths: string[];
        targetSessionId: string;
        targetDir: string;
        mode: 'copy' | 'move';
        conflictPolicy?: ConflictAction;
      };
      if (!sourceSessionId || !targetSessionId || !Array.isArray(sourcePaths) || sourcePaths.length === 0) {
        return res.status(400).json({ error: '缺少源或目标传输参数' });
      }
      const op: 'copy' | 'move' = mode === 'move' ? 'move' : 'copy';
      const canonicalSources = sourcePaths.map((p) => strictCanonicalMutationPath(sourceSessionId, p));
      const canonicalTargetDir = strictCanonicalMutationPath(targetSessionId, targetDir);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: op,
        sessionId: targetSessionId,
        sourceSessionId,
        expectedPaths: canonicalSources,
        expectedTargetDir: canonicalTargetDir,
      });
      const job = startCopyOrMoveJob(
        {
          sourceSessionId,
          sourcePaths: canonicalSources,
          targetSessionId,
          targetDir: canonicalTargetDir,
          mode: op,
          conflictPolicy: conflictPolicy && ['overwrite', 'skip', 'rename'].includes(conflictPolicy) ? conflictPolicy : undefined,
        },
        grant
      );
      res.json(job);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/upload', requirePendingUploadGrant, upload.array('files', 500), (req, res) => {
    const uploaded = (req.files as Express.Multer.File[]) || [];
    const cleanupUploaded = () => {
      for (const f of uploaded) {
        fs.promises.unlink(f.path).catch(() => {});
      }
    };
    try {
      const targetSessionId = String(req.body.targetSessionId || 'local');
      const targetDir = String(req.body.targetDir || '');
      const conflictPolicy = req.body.conflictPolicy as ConflictAction | undefined;
      if (uploaded.length === 0) {
        return res.status(400).json({ error: '未接收到上传文件' });
      }

      const canonicalTargetDir = strictCanonicalMutationPath(targetSessionId, targetDir);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'upload',
        sessionId: targetSessionId,
        expectedTargetDir: canonicalTargetDir,
      });

      let relativePaths: string[] = [];
      if (typeof req.body.relativePaths === 'string') {
        try {
          const parsed = JSON.parse(req.body.relativePaths);
          if (Array.isArray(parsed)) relativePaths = parsed;
        } catch {
          relativePaths = [];
        }
      }

      const files = uploaded.map((f, idx) => ({
        tempPath: f.path,
        relativePath: relativePaths[idx] || Buffer.from(f.originalname, 'latin1').toString('utf8'),
        size: f.size,
      }));

      const job = startUploadBatchJob(
        {
          targetSessionId,
          targetDir: canonicalTargetDir,
          files,
          conflictPolicy: conflictPolicy && ['overwrite', 'skip', 'rename'].includes(conflictPolicy) ? conflictPolicy : undefined,
        },
        grant
      );
      res.json(job);
    } catch (err) {
      cleanupUploaded();
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/preferences', (_req, res) => {
    refreshQueuePreferences();
    res.json({ ok: true });
  });

  app.post('/api/transfers/:id/pause', (req, res) => {
    res.json({ ok: typeof req.body?.paused === 'boolean' && setPaused(req.params.id, req.body.paused) });
  });

  app.get('/api/transfers/:id/retry', (req, res) => {
    res.json(getTransferRetryMeta(req.params.id));
  });

  app.post('/api/transfers/:id/cancel', (req, res) => {
    const ok = cancelTransfer(req.params.id);
    res.json({ ok });
  });

  app.post('/api/transfers/:id/retry', (req, res) => {
    try {
      const meta = getTransferRetryMeta(req.params.id);
      if (!meta) return res.status(400).json({ error: '该传输任务无法重试' });
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: meta.operation,
        sessionId: meta.sessionId,
        sourceSessionId: meta.sourceSessionId,
        expectedPaths: meta.sourcePaths,
        expectedTargetDir: meta.targetDir,
      });
      const ok = retryTransfer(req.params.id, grant);
      if (!ok) {
        releaseWriteGrant(grant, '重试任务未能启动，已立即恢复只读锁定');
        return res.status(400).json({ error: '该传输任务无法重试' });
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/resolve', (req, res) => {
    const { action, applyToAll } = req.body as { action: ConflictAction; applyToAll?: boolean };
    if (!['overwrite', 'skip', 'rename', 'merge'].includes(action)) {
      return res.status(400).json({ error: '无效的冲突处理动作' });
    }
    const ok = resolveTransferConflict(req.params.id, action, Boolean(applyToAll));
    res.json({ ok });
  });

  app.post('/api/transfers/clear', (_req, res) => {
    clearCompletedTransfers();
    res.json({ ok: true });
  });
}
