import { UPLOAD_RETENTION } from './uploadStorage.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { hashFile, inspect, pathsFor, publish, stageFile, unchanged } from './transferFiles.ts';
import type { ConflictAction, TransferJob, FileEntry } from '../src/shared/types.ts';
import { type ActiveWriteGrant, bindJobToWriteGrant } from './safetyLock.ts';
import {
  createDirectory,
  createSessionReadStream,
  removeTransferEntry,
  getSessionInfo,
  joinSessionPath,
  listDirectory,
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
  if (!internal || !['queued', 'conflict', 'running'].includes(internal.job.status)) return false;
  internal.abortController.abort();
  if (internal.conflictWaiter) {
    internal.conflictWaiter.resolve({ action: 'skip', applyToAll: true });
    internal.conflictWaiter = undefined;
  }
  internal.job.status = 'cancelled';
  internal.job.conflict = undefined;
  internal.job.speedBps = 0;
  internal.job.etaSeconds = null;
  // Release in the job finally block after cleanup of its own staging file.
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
  if (action === 'merge' && !internal.job.conflict?.directories) return false;
  if (action === 'overwrite' && internal.job.conflict?.directories && !internal.job.conflict.canReplace) return false;
  const waiter = internal.conflictWaiter;
  internal.conflictWaiter = undefined;
  internal.job.conflict = undefined;
  internal.job.status = 'running';
  if (applyToAll && action !== 'merge') {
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
  if (!internal || !internal.retryFn || internal.activeGrantRelease) return false;
  if (internal.job.status !== 'failed' && internal.job.status !== 'cancelled') return false;

  internal.abortController = new AbortController();
  internal.job.status = 'queued';
  internal.job.error = undefined;
  internal.job.conflict = undefined;
  internal.job.bytesTransferred = 0;
  internal.job.filesCompleted = 0;
  internal.job.skipped = 0;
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
  targetMtime: number,
  directories = false,
  canReplace = false
): Promise<ConflictAction> {
  internal.abortController.signal.throwIfAborted();
  if (internal.conflictPolicy) {
    return directories && internal.conflictPolicy === 'overwrite' ? 'merge' : internal.conflictPolicy;
  }

  internal.job.status = 'conflict';
  internal.job.speedBps = 0;
  internal.job.etaSeconds = null;
  internal.job.conflict = {
    sourcePath,
    targetPath,
    fileName: pathsFor(internal.job.targetSessionId!).basename(targetPath),
    directories, canReplace,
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
  const dir = pathsFor(sessionId).dirname(targetPath);
  const ext = pathsFor(sessionId).extname(targetPath);
  const base = pathsFor(sessionId).basename(targetPath, ext);
  for (let i = 1; i < 1000; i++) {
    const candidate = joinSessionPath(sessionId, dir, `${base} (${i})${ext}`);
    const exists = await inspect(sessionId, candidate);
    if (!exists) return candidate;
  }
  return joinSessionPath(sessionId, dir, `${base}-${Date.now()}${ext}`);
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
      ? pathsFor(params.sourceSessionId).basename(params.sourcePaths[0])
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

      const { sourceSessionId: src, targetSessionId: dst, mode } = params;
      const { job } = internal;
      const { signal } = internal.abortController;
      const moving = mode === 'move';
      const nativeMove = moving && src === dst;
      const verified: { entry: FileEntry; destination: string; digest: string }[] = [];
      const directories: string[] = [];
      job.totalBytes = 0;
      job.totalFiles = 0;
      job.skipped = 0;
      job.backups ??= [];

      const transfer = async (entry: FileEntry, dest: string, root: boolean): Promise<void> => {
        signal.throwIfAborted();
        const source = entry.path;
        const directory = entry.kind === 'directory';
        const paths = pathsFor(src);
        if (src === dst) {
          const relative = paths.relative(source, dest);
          if (!relative) {
            if (moving) return;
            dest = await findAvailableName(dst, dest);
          } else if (directory && relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative)) {
            throw new Error('不能将目录传输到自身的子目录');
          }
        }
        let existing = await inspect(dst, dest);
        let merge = false;
        if (existing) {
          const bothDirs = directory && existing.kind === 'directory';
          const action = bothDirs && !root ? 'merge' : await waitForConflictDecision(
            internal, source, dest, entry.size, existing.size, existing.mtime, bothDirs, nativeMove && bothDirs
          );
          signal.throwIfAborted();
          if (action === 'skip') {
            job.skipped = (job.skipped ?? 0) + 1;
            return;
          }
          if (action === 'rename') {
            dest = await findAvailableName(dst, dest);
            existing = null;
          } else if (bothDirs) {
            merge = action === 'merge' || !nativeMove;
          } else if (directory || existing.kind !== 'file' || entry.kind !== 'file') {
            throw new Error(`目标类型不兼容：${dest}`);
          }
        }

        job.currentFile = entry.name;
        signal.throwIfAborted();
        if (nativeMove && !merge) {
          job.totalFiles++;
          const backup = await publish(dst, source, dest, existing, signal);
          if (backup) job.backups!.push(backup);
          job.filesCompleted++;
        } else if (directory) {
          if (!existing) await createDirectory(dst, dest);
          const { entries } = await listDirectory(src, source);
          for (const child of entries) {
            await transfer(child, joinSessionPath(dst, dest, child.name), false);
          }
          if (moving) directories.push(source);
        } else {
          if (entry.kind !== 'file') throw new Error(`不能跨目录复制符号链接：${source}`);
          job.totalFiles++;
          job.totalBytes += entry.size;
          const digest = await stageFile(dst, dest, existing, entry.size,
            () => createSessionReadStream(src, source), signal, bytes => {
              job.bytesTransferred += bytes;
              broadcastJob(internal, false);
            });
          if (moving) verified.push({ entry, destination: dest, digest });
          job.filesCompleted++;
        }
        broadcastJob(internal, true);
      };

      for (const source of params.sourcePaths) {
        const entry = await inspect(src, source);
        if (!entry) throw new Error(`源路径不存在：${source}`);
        await transfer(entry, joinSessionPath(dst, params.targetDir, pathsFor(src).basename(source)), true);
      }

      // Defer source deletion until the whole batch has copied successfully.
      for (const { entry, destination, digest } of verified) {
        const target = await inspect(dst, destination);
        if (target?.kind !== 'file' || !unchanged(entry, await inspect(src, entry.path)) ||
            await hashFile(dst, destination, signal) !== digest ||
            await hashFile(src, entry.path, signal) !== digest ||
            !unchanged(target, await inspect(dst, destination)) ||
            !unchanged(entry, await inspect(src, entry.path))) {
          throw new Error(`文件已变化，保留源文件：${entry.path}`);
        }
        signal.throwIfAborted();
        await removeTransferEntry(src, entry.path);
      }
      for (const directory of directories) {
        signal.throwIfAborted();
        if ((await listDirectory(src, directory)).entries.length) continue;
        signal.throwIfAborted();
        await removeTransferEntry(src, directory, true);
      }
      signal.throwIfAborted();
      internal.job.status = 'completed';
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

  let expiry: NodeJS.Timeout | undefined;
  const cleanupTempFiles = () => {
    clearTimeout(expiry);
    internal.retryFn = undefined;
    internal.retryMeta = undefined;
    if (internal.job.status !== 'completed') internal.job.retryExpired = true;
    for (const f of params.files) {
      fs.promises.unlink(f.tempPath).catch(() => {});
    }
  };

  const run = async () => {
    clearTimeout(expiry);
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

        const existing = await inspect(params.targetSessionId, destPath);
        if (existing) {
          const action = await waitForConflictDecision(
            internal,
            file.relativePath,
            destPath,
            file.size,
            existing.size,
            existing.mtime
          );
          internal.abortController.signal.throwIfAborted();
          if (action === 'skip') {
            internal.job.skipped = (internal.job.skipped ?? 0) + 1;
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

        await stageFile(params.targetSessionId, destPath, existing?.path === destPath ? existing : null,
          file.size, () => fs.createReadStream(file.tempPath), internal.abortController.signal, bytes => {
            internal.job.bytesTransferred += bytes;
            broadcastJob(internal, false);
          });
        internal.job.filesCompleted++;
        broadcastJob(internal, true);
      }

      internal.abortController.signal.throwIfAborted();
      internal.job.status = 'completed';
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
      if (jobs.has(id)) {
        expiry = setTimeout(() => {
          cleanupTempFiles();
          broadcastJob(internal, true);
        }, UPLOAD_RETENTION).unref();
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
  signal: AbortSignal;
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
    signal: internal.abortController.signal,
    addBytes: (n: number) => {
      if (internal.job.status !== 'running') return;
      internal.job.bytesTransferred += n;
      broadcastJob(internal, false);
    },
    complete: () => {
      if (internal.job.status !== 'running') return;
      internal.job.status = 'completed';
      internal.job.filesCompleted = internal.job.totalFiles;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      broadcastJob(internal, true);
    },
    fail: (msg: string) => {
      if (internal.job.status !== 'running') return;
      internal.job.status = 'failed';
      internal.job.error = msg;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = null;
      broadcastJob(internal, true);
    },
  };
}
