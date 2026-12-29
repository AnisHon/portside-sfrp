import { TransferQueue, TransferSlot } from './transferQueue.ts';
import { endpoint, matchSession, TransferHistory, validUpload, type TransferRecord } from './transferRecovery.ts';
import { getFileOpenPreferences } from './preferences.ts';
import type { StageControl } from './transferFiles.ts';
import { decide } from './transferConflicts.ts';
import { executeTransfer, executeUpload } from './transferExecution.ts';
import { UPLOAD_RETENTION } from './uploadStorage.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { pathsFor } from './transferFiles.ts';
import type { ConflictAction, TransferJob } from '../src/shared/types.ts';
import { type ActiveWriteGrant, bindJobToWriteGrant } from './safetyLock.ts';
import { getSessionInfo } from './sessionManager.ts';

export type Broadcast = (item: InternalJob, force?: boolean) => void;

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

export interface InternalJob extends TransferRecord {
  slot?: TransferSlot;
  restored?: boolean;
  persistedAt?: number;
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

const queue = new TransferQueue();
let history: TransferHistory | undefined;

export function restoreTransfers(store = new TransferHistory()) {
  history = store;
  for (const record of store.load()) {
    if (jobs.has(record.job.id)) continue;
    jobs.set(record.job.id, {
      ...record, restored: true, abortController: new AbortController(), conflictPolicy: null,
      lastBroadcastAt: 0, lastSpeedSampleAt: 0, lastSpeedSampleBytes: 0,
    });
  }
}

function persist(item: InternalJob) {
  if (!history || jobs.get(item.job.id) !== item) return;
  history.save(item);
  item.persistedAt = Date.now();
}

export function refreshQueuePreferences() {
  queue.configure(getFileOpenPreferences());
}

function allocate(item: InternalJob) {
  refreshQueuePreferences();
  const slot = new TransferSlot(queue, item.abortController.signal, () => {
    if (item.slot === slot && item.job.status === 'queued') {
      item.job.status = 'running';
      broadcastJob(item, true);
    }
  });
  item.slot = slot;
  return slot;
}

export function setPaused(id: string, paused: boolean) {
  const item = jobs.get(id);
  if (!item?.slot || item.job.status !== (paused ? 'running' : 'paused')) return false;
  item.job.status = paused ? 'paused' : 'queued';
  item.job.speedBps = 0;
  if (paused) item.slot.pause();
  else {
    item.lastSpeedSampleAt = Date.now();
    item.lastSpeedSampleBytes = item.job.bytesTransferred;
    item.slot.resume();
    void item.slot.ready().catch(() => {});
  }
  broadcastJob(item, true);
  return true;
}

function stageControl(item: InternalJob, source: string, mtime: number): StageControl {
  const slot = item.slot!;
  const previous = item.checkpoint?.source === source ? item.checkpoint : item.pendingCheckpoint;
  return {
    source, mtime, previous,
    wait: bytes => slot.checkpoint(bytes),
    resumed: bytes => {
      item.job.resumedBytes = (item.job.resumedBytes ?? 0) + bytes;
      item.lastSpeedSampleBytes += bytes;
    },
    save: point => {
      if (point && item.checkpoint && item.checkpoint.source !== source) item.pendingCheckpoint = item.checkpoint;
      if (item.pendingCheckpoint?.source === source) item.pendingCheckpoint = undefined;
      item.checkpoint = point;
      if (!point) item.job.temporaryBytes = item.job.kind === 'upload' ? item.job.totalBytes : 0;
      if (point) persist(item);
    },
  };
}

function launch(item: InternalJob, grant: ActiveWriteGrant, run: () => Promise<void>) {
  const bound = bindJobToWriteGrant(grant, () => cancelTransfer(item.job.id));
  const slot = allocate(item);
  item.activeGrantRelease = bound.release;
  void bound.run(run).finally(() => {
    slot.finish();
    if (item.slot === slot) {
      item.activeGrantRelease = undefined;
      item.slot = undefined;
    }
    bound.release();
  });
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
  if (jobs.get(internal.job.id) !== internal) return;
  const now = Date.now();
  if (!force && now - internal.lastBroadcastAt < 120) return;

  // Update speed & ETA
  const elapsedMs = now - internal.lastSpeedSampleAt;
  if (internal.job.status === 'running' && elapsedMs >= 250) {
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

  if (internal.job.status !== 'running' || now - (internal.persistedAt ?? 0) >= 1000) persist(internal);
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
  if (!internal || !['queued', 'conflict', 'running', 'paused', 'interrupted'].includes(internal.job.status)) return false;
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
  return decide(internal, action, applyToAll, broadcastJob);
}

export function getTransferRetryMeta(jobId: string): TransferRetryMeta | null {
  const internal = jobs.get(jobId);
  if (!internal || internal.job.retryExpired) return null;
  if (internal.restored) {
    const { job, source, target } = internal;
    const sessionId = matchSession(target);
    const sourceSessionId = matchSession(source);
    if (!['failed', 'cancelled', 'interrupted'].includes(job.status) || !sessionId || job.kind === 'download') return null;
    if (sourceSessionId === sessionId && job.sourceSessionId !== job.targetSessionId) return null;
    if (job.kind === 'upload' ? !validUpload(internal.files) : !sourceSessionId || !job.sourcePaths?.length) return null;
    return { operation: job.kind, sessionId, sourceSessionId, sourcePaths: job.sourcePaths, targetDir: job.targetPath };
  }
  if (!internal.retryFn || !internal.retryMeta) return null;
  if (internal.target !== endpoint(internal.retryMeta.sessionId) ||
      internal.source !== endpoint(internal.retryMeta.sourceSessionId)) return null;
  if (internal.job.status !== 'failed' && internal.job.status !== 'cancelled') return null;
  return internal.retryMeta;
}

export function retryTransfer(jobId: string, grant: ActiveWriteGrant): boolean {
  const internal = jobs.get(jobId);
  if (internal?.restored) {
    const meta = getTransferRetryMeta(jobId);
    if (!meta || meta.sessionId !== grant.sessionId || meta.sourceSessionId !== grant.sourceSessionId) return false;
    const target = { targetSessionId: meta.sessionId, targetDir: meta.targetDir };
    if (meta.operation === 'upload') startUploadBatchJob({ ...target, files: internal.files! }, grant, internal);
    else startCopyOrMoveJob({ ...target, mode: meta.operation, sourceSessionId: meta.sourceSessionId!,
      sourcePaths: meta.sourcePaths! }, grant, internal);
    return true;
  }
  if (!internal || !internal.retryFn || internal.activeGrantRelease) return false;
  if (internal.job.status !== 'failed' && internal.job.status !== 'cancelled') return false;

  internal.abortController = new AbortController();
  internal.job.status = 'queued';
  internal.job.error = undefined;
  internal.job.conflict = undefined;
  internal.job.bytesTransferred = 0;
  internal.job.filesCompleted = 0;
  internal.job.skipped = 0;
  internal.job.verifiedFiles = 0;
  internal.job.resumedBytes = 0;
  internal.job.temporaryBytes = internal.job.kind === 'upload' ? internal.job.totalBytes : 0;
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
      if (item.restored && validUpload(item.files)) {
        for (const file of item.files!) fs.promises.unlink(file.tempPath).catch(() => {});
      }
      history?.remove(id);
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

export function startCopyOrMoveJob(
  params: {
    sourceSessionId: string;
    sourcePaths: string[];
    targetSessionId: string;
    targetDir: string;
    mode: 'copy' | 'move';
    conflictPolicy?: ConflictAction;
  },
  grant: ActiveWriteGrant,
  restored?: TransferRecord
): TransferJob {
  const id = restored?.job.id ?? `xfer-${crypto.randomUUID()}`;
  const now = Date.now();
  const srcInfo = getSessionInfo(params.sourceSessionId);
  const dstInfo = getSessionInfo(params.targetSessionId);

  const label =
    params.sourcePaths.length === 1
      ? pathsFor(params.sourceSessionId).basename(params.sourcePaths[0])
      : `${params.sourcePaths.length} 个项目`;

  const internal: InternalJob = {
    source: endpoint(params.sourceSessionId), target: endpoint(params.targetSessionId),
    checkpoint: restored?.checkpoint, pendingCheckpoint: restored?.pendingCheckpoint,
    job: {
      id,
      backups: restored?.job.backups,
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
      await internal.slot!.checkpoint();

      await executeTransfer(params, internal, broadcastJob, stageControl);
      internal.pendingCheckpoint = undefined;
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

  const launchWithGrant = (activeGrant: ActiveWriteGrant) => launch(internal, activeGrant, run);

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
  grant: ActiveWriteGrant,
  restored?: TransferRecord
): TransferJob {
  const id = restored?.job.id ?? `xfer-${crypto.randomUUID()}`;
  const now = Date.now();
  const dstInfo = getSessionInfo(params.targetSessionId);
  const totalBytes = params.files.reduce((acc, f) => acc + f.size, 0);

  const label =
    params.files.length === 1
      ? path.posix.basename(params.files[0].relativePath)
      : `上传 ${params.files.length} 个文件`;

  const internal: InternalJob = {
    target: endpoint(params.targetSessionId), files: params.files,
    checkpoint: restored?.checkpoint, pendingCheckpoint: restored?.pendingCheckpoint,
    job: {
      id,
      temporaryBytes: totalBytes,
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
    internal.files = undefined;
    internal.job.temporaryBytes = 0;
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
      await internal.slot!.checkpoint();

      await executeUpload(params, internal, broadcastJob, stageControl);
      internal.pendingCheckpoint = undefined;
      internal.job.status = 'completed';
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      cleanupTempFiles();
      broadcastJob(internal, true);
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

  const launchWithGrant = (activeGrant: ActiveWriteGrant) => launch(internal, activeGrant, run);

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
  wait: (bytes?: number) => Promise<void>;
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
      status: 'queued',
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

  const slot = allocate(internal);
  return {
    wait: bytes => slot.checkpoint(bytes),
    job: internal.job,
    signal: internal.abortController.signal,
    addBytes: (n: number) => {
      if (internal.job.status !== 'running') return;
      internal.job.bytesTransferred += n;
      broadcastJob(internal, false);
    },
    complete: () => {
      if (!['running', 'paused', 'queued'].includes(internal.job.status)) return;
      slot.finish();
      internal.job.status = 'completed';
      internal.job.filesCompleted = internal.job.totalFiles;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = 0;
      broadcastJob(internal, true);
    },
    fail: (msg: string) => {
      if (!['running', 'paused', 'queued'].includes(internal.job.status)) return;
      slot.finish();
      internal.job.status = 'failed';
      internal.job.error = msg;
      internal.job.speedBps = 0;
      internal.job.etaSeconds = null;
      broadcastJob(internal, true);
    },
  };
}
