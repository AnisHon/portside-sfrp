import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import type { ConflictAction, TransferJob } from '../src/shared/types.ts';
import { type ActiveWriteGrant, bindJobToWriteGrant } from './safetyLock.ts';
import {
  createDirectory,
  createSessionReadStream,
  createSessionWriteStream,
  deletePathRecursive,
  getSessionInfo,
  joinSessionPath,
  listDirectory,
  renamePath,
  statPath,
} from './sessionManager.ts';

interface ConflictWaiter {
  resolve: (decision: { action: ConflictAction; applyToAll: boolean }) => void;
}

export interface TransferRetryMeta {
  operation: 'copy' | 'move' | 'upload';
  sessionId: string;
  sourceSessionId?: string;
  sourcePaths?: string[];
  targetDir: string;
}

interface InternalJob {
  job: TransferJob;
  abortController: AbortController;
  conflictPolicy: ConflictAction | null;
  conflictWaiter?: ConflictWaiter;
  retryFn?: (grant: ActiveWriteGrant) => void;
  retryMeta?: TransferRetryMeta;
  cleanupFn?: () => void;
  activeGrantRelease?: (detail?: string) => void;
  lastBroadcastAt: number;
  lastSpeedSampleAt: number;
  lastSpeedSampleBytes: number;
}

const jobs = new Map<string, InternalJob>();
const sseClients = new Set<Response>();

export function registerTransferSseClient(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  sseClients.add(res);

  // Send initial snapshot
  const snapshot = listTransfers();
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

  const keepalive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepalive);
      sseClients.delete(res);
    }
  }, 20000);

  res.on('close', () => {
    clearInterval(keepalive);
    sseClients.delete(res);
  });
}

function broadcastJob(internal: InternalJob, force = false): void {
  const now = Date.now();
  if (!force && now - internal.lastBroadcastAt < 120) return;

  // Update speed & ETA
  const elapsedMs = now - internal.lastSpeedSampleAt;
  if (elapsedMs >= 250) {
    const deltaBytes = Math.max(0, internal.job.bytesTransferred - internal.lastSpeedSampleBytes);
    const instSpeed = (deltaBytes / elapsedMs) * 1000;
    internal.job.speedBps = internal.job.speedBps > 0
      ? Math.round(internal.job.speedBps * 0.6 + instSpeed * 0.4)
      : Math.round(instSpeed);
    internal.lastSpeedSampleAt = now;
    internal.lastSpeedSampleBytes = internal.job.bytesTransferred;
  }

  const remaining = Math.max(0, internal.job.totalBytes - internal.job.bytesTransferred);
  internal.job.etaSeconds =
    internal.job.status === 'running' && internal.job.speedBps > 0
      ? Math.ceil(remaining / internal.job.speedBps)
      : null;
  internal.job.updatedAt = now;
  internal.lastBroadcastAt = now;

  const payload = `event: update\ndata: ${JSON.stringify(internal.job)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function listTransfers(): TransferJob[] {
  return Array.from(jobs.values())
    .map((j) => j.job)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function cancelTransfer(jobId: string): boolean {
  const internal = jobs.get(jobId);
  if (!internal) return false;
  internal.abortController.abort();
  if (internal.conflictWaiter) {
    internal.conflictWaiter.resolve({ action: 'skip', applyToAll: true });
    internal.conflictWaiter = undefined;
  }
  internal.job.status = 'cancelled';
  internal.job.conflict = undefined;
  internal.job.speedBps = 0;
  internal.job.etaSeconds = null;
  const release = internal.activeGrantRelease;
  internal.activeGrantRelease = undefined;
  release?.('传输任务已取消，已立即恢复只读锁定');
  broadcastJob(internal, true);
  return true;
}

export function resolveTransferConflict(
  jobId: string,
  action: ConflictAction,
  applyToAll: boolean
): boolean {
  const internal = jobs.get(jobId);
  if (!internal || !internal.conflictWaiter) return false;
  const waiter = internal.conflictWaiter;
  internal.conflictWaiter = undefined;
  internal.job.conflict = undefined;
  internal.job.status = 'running';
  if (applyToAll) {
    internal.conflictPolicy = action;
  }
  broadcastJob(internal, true);
  waiter.resolve({ action, applyToAll });
  return true;
}

export function getTransferRetryMeta(jobId: string): TransferRetryMeta | null {
  const internal = jobs.get(jobId);
  if (!internal || !internal.retryFn || !internal.retryMeta) return null;
  if (internal.job.status !== 'failed' && internal.job.status !== 'cancelled') return null;
  return internal.retryMeta;
}

export function retryTransfer(jobId: string, grant: ActiveWriteGrant): boolean {
  const internal = jobs.get(jobId);
  if (!internal || !internal.retryFn) return false;
  if (internal.job.status !== 'failed' && internal.job.status !== 'cancelled') return false;

  internal.abortController = new AbortController();
  internal.job.status = 'queued';
  internal.job.error = undefined;
  internal.job.conflict = undefined;
  internal.job.bytesTransferred = 0;
  internal.job.filesCompleted = 0;
  internal.job.speedBps = 0;
  internal.job.etaSeconds = null;
  internal.lastSpeedSampleAt = Date.now();
  internal.lastSpeedSampleBytes = 0;
  broadcastJob(internal, true);

  internal.retryFn(grant);
  return true;
}

export function clearCompletedTransfers(): void {
  for (const [id, item] of jobs.entries()) {
    if (
      item.job.status === 'completed' ||
      item.job.status === 'cancelled' ||
      item.job.status === 'failed'
    ) {
      item.cleanupFn?.();
      jobs.delete(id);
    }
  }
  const snapshot = listTransfers();
  const payload = `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

async function waitForConflictDecision(
  internal: InternalJob,
  sourcePath: string,
  targetPath: string,
  sourceSize: number,
  targetSize: number,
  targetMtime: number
): Promise<ConflictAction> {
  if (internal.conflictPolicy) return internal.conflictPolicy;

  internal.job.status = 'conflict';
  internal.job.speedBps = 0;
  internal.job.etaSeconds = null;
  internal.job.conflict = {
    sourcePath,
    targetPath,
    fileName: path.posix.basename(targetPath),
    sourceSize,
    targetSize,
    targetMtime,
  };
  broadcastJob(internal, true);

  const decision = await new Promise<{ action: ConflictAction; applyToAll: boolean }>((resolve) => {
    internal.conflictWaiter = { resolve };
  });
  return decision.action;
}

async function findAvailableName(sessionId: string, targetPath: string): Promise<string> {
  const dir = sessionId === 'local' ? path.dirname(targetPath) : path.posix.dirname(targetPath);
  const ext = path.posix.extname(targetPath);
  const base = path.posix.basename(targetPath, ext);
  for (let i = 1; i < 1000; i++) {
    const candidate = joinSessionPath(sessionId, dir, `${base} (${i})${ext}`);
    const exists = await statPath(sessionId, candidate);
    if (!exists) return candidate;
  }
  return joinSessionPath(sessionId, dir, `${base}-${Date.now()}${ext}`);
}

async function streamFileTransfer(
  readStream: NodeJS.ReadableStream,
  writeStream: NodeJS.WritableStream,
  internal: InternalJob
): Promise<void> {
  const signal = internal.abortController.signal;
  if (signal.aborted) {
    throw new Error('已取消传输');
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      (readStream as fs.ReadStream).destroy?.();
      (writeStream as fs.WriteStream).destroy?.();
      finish(new Error('已取消传输'));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    readStream.on('data', (chunk: Buffer) => {
      internal.job.bytesTransferred += chunk.length;
      broadcastJob(internal, false);
    });

    readStream.once('error', (err) => {
      (writeStream as fs.WriteStream).destroy?.();
      finish(err);
    });
    writeStream.once('error', (err) => {
      (readStream as fs.ReadStream).destroy?.();
      finish(err);
    });
    writeStream.once('close', () => finish());
    writeStream.once('finish', () => {
      // Wait for close when available; local fs emits both finish and close
    });

    readStream.pipe(writeStream);
  });
}

interface TransferLeaf {
  sourcePath: string;
  targetPath: string;
  size: number;
  isDir: boolean;
}

async function collectTree(
  srcSessionId: string,
  srcPath: string,
  dstSessionId: string,
  dstPath: string,
  leaves: TransferLeaf[]
): Promise<void> {
  const st = await statPath(srcSessionId, srcPath);
  if (!st) throw new Error(`源路径不存在: ${srcPath}`);

  if (st.kind === 'directory') {
    leaves.push({ sourcePath: srcPath, targetPath: dstPath, size: 0, isDir: true });
    const { entries } = await listDirectory(srcSessionId, srcPath);
    for (const child of entries) {
      await collectTree(
        srcSessionId,
        child.path,
        dstSessionId,
        joinSessionPath(dstSessionId, dstPath, child.name),
        leaves
      );
    }
  } else {
    leaves.push({ sourcePath: srcPath, targetPath: dstPath, size: st.size, isDir: false });
  }
}

export function startCopyOrMoveJob(
  params: {
    sourceSessionId: string;
    sourcePaths: string[];
    targetSessionId: string;
    targetDir: string;
    mode: 'copy' | 'move';
    conflictPolicy?: ConflictAction;
  },
  grant: ActiveWriteGrant
): TransferJob {
  const id = `xfer-${crypto.randomUUID()}`;
  const now = Date.now();
  const srcInfo = getSessionInfo(params.sourceSessionId);
  const dstInfo = getSessionInfo(params.targetSessionId);

  const label =
    params.sourcePaths.length === 1
      ? path.posix.basename(params.sourcePaths[0])
      : `${params.sourcePaths.length} 个项目`;

  const internal: InternalJob = {
    job: {
      id,
      kind: params.mode,
      label,
      sourceLabel: srcInfo?.label ?? params.sourceSessionId,
      targetLabel: dstInfo?.label ?? params.targetSessionId,
      sourceSessionId: params.sourceSessionId,
      targetSessionId: params.targetSessionId,
      sourcePath: params.sourcePaths[0],
      sourcePaths: [...params.sourcePaths],
      targetPath: params.targetDir,
      status: 'queued',
      bytesTransferred: 0,
      totalBytes: 0,
      filesCompleted: 0,
      totalFiles: params.sourcePaths.length,
      speedBps: 0,
      etaSeconds: null,
      createdAt: now,
      updatedAt: now,
    },
    abortController: new AbortController(),
    conflictPolicy: params.conflictPolicy ?? null,
    lastBroadcastAt: 0,
    lastSpeedSampleAt: now,
    lastSpeedSampleBytes: 0,
  };

  const run = async () => {
    try {
      internal.job.status = 'running';
      broadcastJob(internal, true);

      // Fast path: move within same session using native FS / SFTP server-side rename (zero client streaming)
      if (params.mode === 'move' && params.sourceSessionId === params.targetSessionId) {
        internal.job.totalFiles = params.sourcePaths.length;
        const sep = params.targetSessionId === 'local' ? path.sep : '/';
        for (const srcPath of params.sourcePaths) {
          if (internal.abortController.signal.aborted) throw new Error('已取消传输');
          const name = params.targetSessionId === 'local' ? path.basename(srcPath) : path.posix.basename(srcPath);
          let destPath = joinSessionPath(params.targetSessionId, params.targetDir, name);
          // Skip no-op same-location move or moving a folder into itself/descendant
          if (destPath === srcPath || destPath.startsWith(srcPath + sep)) {
            internal.job.filesCompleted++;
            broadcastJob(internal, true);
            continue;
          }
          let overwriteTarget = false;
          const existing = await statPath(params.targetSessionId, destPath);
          if (existing) {
            const srcStat = await statPath(params.sourceSessionId, srcPath);
            const action = await waitForConflictDecision(
              internal,
              srcPath,
              destPath,
              srcStat?.size ?? 0,
              existing.size,
              existing.mtime
            );
            if (action === 'skip') {
              internal.job.filesCompleted++;
              broadcastJob(internal, true);
              continue;
            }
            if (action === 'rename') {
              destPath = await findAvailableName(params.targetSessionId, destPath);
            } else if (action === 'overwrite') {
              overwriteTarget = true;
              if (existing.kind === 'directory') {
                await deletePathRecursive(params.targetSessionId, destPath);
              }
            }
          }
          internal.job.currentFile = name;
          broadcastJob(internal, true);
          await renamePath(params.sourceSessionId, srcPath, destPath, { overwrite: overwriteTarget });
          internal.job.filesCompleted++;
          broadcastJob(internal, true);
        }

        internal.job.status = 'completed';
        internal.job.speedBps = 0;
        internal.job.etaSeconds = 0;
        broadcastJob(internal, true);
        return;
      }

      // Collect full recursive tree
      const leaves: TransferLeaf[] = [];
      for (const srcPath of params.sourcePaths) {
        const name = path.posix.basename(srcPath);
        let destRoot = joinSessionPath(params.targetSessionId, params.targetDir, name);
        // Copy onto self -> automatically rename to avoid self-truncation
        if (params.sourceSessionId === params.targetSessionId && destRoot === srcPath) {
          destRoot = await findAvailableName(params.targetSessionId, destRoot);
        }
        await collectTree(params.sourceSessionId, srcPath, params.targetSessionId, destRoot, leaves);
      }

      const fileLeaves = leaves.filter((l) => !l.isDir);
      internal.job.totalFiles = Math.max(1, fileLeaves.length);
      internal.job.totalBytes = fileLeaves.reduce((acc, l) => acc + l.size, 0);
      broadcastJob(internal, true);

      for (const leaf of leaves) {
        if (internal.abortController.signal.aborted) throw new Error('已取消传输');

        if (leaf.isDir) {
          await createDirectory(params.targetSessionId, leaf.targetPath);
          continue;
        }

        let destPath = leaf.targetPath;
        const existing = await statPath(params.targetSessionId, destPath);
        if (existing) {
          const action = await waitForConflictDecision(
            internal,
            leaf.sourcePath,
            destPath,
            leaf.size,
            existing.size,
            existing.mtime
          );
          if (action === 'skip') {
            internal.job.bytesTransferred += leaf.size;
            internal.job.filesCompleted++;
            broadcastJob(internal, true);
            continue;
          }
          if (action === 'rename') {
            destPath = await findAvailableName(params.targetSessionId, destPath);
          }
        }

        internal.job.currentFile = path.posix.basename(destPath);
        broadcastJob(internal, true);

        const rs = createSessionReadStream(params.sourceSessionId, leaf.sourcePath);
        const ws = createSessionWriteStream(params.targetSessionId, destPath);
        await streamFileTransfer(rs, ws, internal);
        internal.job.filesCompleted++;
        broadcastJob(internal, true);
      }

      if (params.mode === 'move') {
        for (const srcPath of params.sourcePaths) {
          await deletePathRecursive(params.sourceSessionId, srcPath);
        }
      }

      internal.job.status = 'completed';
      internal.job.bytesTransferred = internal.job.totalBytes;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      broadcastJob(internal, true);
    } catch (err) {
      if (internal.abortController.signal.aborted) {
        internal.job.status = 'cancelled';
      } else {
        internal.job.status = 'failed';
        internal.job.error = err instanceof Error ? err.message : '传输失败';
      }
      internal.job.speedBps = 0;
      internal.job.etaSeconds = null;
      broadcastJob(internal, true);
    }
  };

  const launchWithGrant = (activeGrant: ActiveWriteGrant) => {
    const bound = bindJobToWriteGrant(activeGrant, () => {
      cancelTransfer(id);
    });
    internal.activeGrantRelease = bound.release;
    void bound.run(run).finally(() => {
      if (internal.activeGrantRelease === bound.release) {
        internal.activeGrantRelease = undefined;
      }
      bound.release();
    });
  };

  internal.retryFn = launchWithGrant;
  internal.retryMeta = {
    operation: params.mode,
    sessionId: params.targetSessionId,
    sourceSessionId: params.sourceSessionId,
    sourcePaths: [...params.sourcePaths],
    targetDir: params.targetDir,
  };
  jobs.set(id, internal);
  broadcastJob(internal, true);
  launchWithGrant(grant);
  return internal.job;
}

export interface UploadedTempFile {
  tempPath: string;
  relativePath: string;
  size: number;
}

export function startUploadBatchJob(
  params: {
    targetSessionId: string;
    targetDir: string;
    files: UploadedTempFile[];
    conflictPolicy?: ConflictAction;
  },
  grant: ActiveWriteGrant
): TransferJob {
  const id = `xfer-${crypto.randomUUID()}`;
  const now = Date.now();
  const dstInfo = getSessionInfo(params.targetSessionId);
  const totalBytes = params.files.reduce((acc, f) => acc + f.size, 0);

  const label =
    params.files.length === 1
      ? path.posix.basename(params.files[0].relativePath)
      : `上传 ${params.files.length} 个文件`;

  const internal: InternalJob = {
    job: {
      id,
      kind: 'upload',
      label,
      sourceLabel: '本地拖拽 / 浏览器上传',
      targetLabel: dstInfo?.label ?? params.targetSessionId,
      targetSessionId: params.targetSessionId,
      targetPath: params.targetDir,
      status: 'queued',
      bytesTransferred: 0,
      totalBytes,
      filesCompleted: 0,
      totalFiles: params.files.length,
      speedBps: 0,
      etaSeconds: null,
      createdAt: now,
      updatedAt: now,
    },
    abortController: new AbortController(),
    conflictPolicy: params.conflictPolicy ?? null,
    lastBroadcastAt: 0,
    lastSpeedSampleAt: now,
    lastSpeedSampleBytes: 0,
  };

  const cleanupTempFiles = () => {
    for (const f of params.files) {
      fs.promises.unlink(f.tempPath).catch(() => {});
    }
  };

  const run = async () => {
    try {
      internal.job.status = 'running';
      broadcastJob(internal, true);

      for (const file of params.files) {
        if (internal.abortController.signal.aborted) throw new Error('已取消上传');

        // Sanitize relative path segments to prevent directory traversal
        const segments = file.relativePath
          .replace(/\\/g, '/')
          .split('/')
          .filter((seg) => seg && seg !== '.' && seg !== '..');
        if (segments.length === 0) continue;

        let currentDir = params.targetDir;
        for (let i = 0; i < segments.length - 1; i++) {
          currentDir = joinSessionPath(params.targetSessionId, currentDir, segments[i]);
          await createDirectory(params.targetSessionId, currentDir);
        }

        const fileName = segments[segments.length - 1];
        let destPath = joinSessionPath(params.targetSessionId, currentDir, fileName);

        const existing = await statPath(params.targetSessionId, destPath);
        if (existing) {
          const action = await waitForConflictDecision(
            internal,
            file.relativePath,
            destPath,
            file.size,
            existing.size,
            existing.mtime
          );
          if (action === 'skip') {
            internal.job.bytesTransferred += file.size;
            internal.job.filesCompleted++;
            broadcastJob(internal, true);
            continue;
          }
          if (action === 'rename') {
            destPath = await findAvailableName(params.targetSessionId, destPath);
          }
        }

        internal.job.currentFile = file.relativePath;
        broadcastJob(internal, true);

        const rs = fs.createReadStream(file.tempPath, { highWaterMark: 64 * 1024 });
        const ws = createSessionWriteStream(params.targetSessionId, destPath);
        await streamFileTransfer(rs, ws, internal);
        internal.job.filesCompleted++;
        broadcastJob(internal, true);
      }

      internal.job.status = 'completed';
      internal.job.bytesTransferred = internal.job.totalBytes;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      broadcastJob(internal, true);
      cleanupTempFiles();
    } catch (err) {
      if (internal.abortController.signal.aborted) {
        internal.job.status = 'cancelled';
      } else {
        internal.job.status = 'failed';
        internal.job.error = err instanceof Error ? err.message : '上传失败';
      }
      internal.job.speedBps = 0;
      internal.job.etaSeconds = null;
      broadcastJob(internal, true);
    }
  };

  const launchWithGrant = (activeGrant: ActiveWriteGrant) => {
    const bound = bindJobToWriteGrant(activeGrant, () => {
      cancelTransfer(id);
    });
    internal.activeGrantRelease = bound.release;
    void bound.run(run).finally(() => {
      if (internal.activeGrantRelease === bound.release) {
        internal.activeGrantRelease = undefined;
      }
      bound.release();
    });
  };

  internal.cleanupFn = cleanupTempFiles;
  internal.retryFn = launchWithGrant;
  internal.retryMeta = {
    operation: 'upload',
    sessionId: params.targetSessionId,
    targetDir: params.targetDir,
  };
  jobs.set(id, internal);
  broadcastJob(internal, true);
  launchWithGrant(grant);
  return internal.job;
}

export function trackStreamDownloadJob(params: {
  sourceSessionId: string;
  sourcePath: string;
  label: string;
  totalBytes: number;
  totalFiles?: number;
}): {
  job: TransferJob;
  addBytes: (n: number) => void;
  complete: () => void;
  fail: (msg: string) => void;
} {
  const id = `xfer-${crypto.randomUUID()}`;
  const now = Date.now();
  const srcInfo = getSessionInfo(params.sourceSessionId);

  const internal: InternalJob = {
    job: {
      id,
      kind: 'download',
      label: params.label,
      sourceLabel: srcInfo?.label ?? params.sourceSessionId,
      targetLabel: '本机下载目录',
      sourceSessionId: params.sourceSessionId,
      sourcePath: params.sourcePath,
      targetPath: params.label,
      status: 'running',
      bytesTransferred: 0,
      totalBytes: params.totalBytes,
      filesCompleted: 0,
      totalFiles: params.totalFiles ?? 1,
      currentFile: params.label,
      speedBps: 0,
      etaSeconds: null,
      createdAt: now,
      updatedAt: now,
    },
    abortController: new AbortController(),
    conflictPolicy: null,
    lastBroadcastAt: 0,
    lastSpeedSampleAt: now,
    lastSpeedSampleBytes: 0,
  };

  jobs.set(id, internal);
  broadcastJob(internal, true);

  return {
    job: internal.job,
    addBytes: (n: number) => {
      internal.job.bytesTransferred += n;
      broadcastJob(internal, false);
    },
    complete: () => {
      internal.job.status = 'completed';
      internal.job.filesCompleted = internal.job.totalFiles;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      broadcastJob(internal, true);
    },
    fail: (msg: string) => {
      internal.job.status = 'failed';
      internal.job.error = msg;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = null;
      broadcastJob(internal, true);
    },
  };
}
