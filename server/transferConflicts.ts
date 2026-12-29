import type { ConflictAction } from '../src/shared/types.ts';
import type { Broadcast, InternalJob } from './transferManager.ts';
import { inspect, pathsFor } from './transferFiles.ts';
import { joinSessionPath } from './sessionManager.ts';

export async function waitForConflictDecision(
  internal: InternalJob,
  broadcastJob: Broadcast,
  sourcePath: string,
  targetPath: string,
  sourceSize: number,
  targetSize: number,
  targetMtime: number,
  directories = false,
  canReplace = false
): Promise<ConflictAction> {
  await internal.slot!.checkpoint();
  if (internal.conflictPolicy) {
    return directories && internal.conflictPolicy === 'overwrite' ? 'merge' : internal.conflictPolicy;
  }

  internal.slot!.pause();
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
  await internal.slot!.checkpoint();
  return decision.action;
}

export async function findAvailableName(sessionId: string, targetPath: string): Promise<string> {
  const dir = pathsFor(sessionId).dirname(targetPath);
  const ext = pathsFor(sessionId).extname(targetPath);
  const base = pathsFor(sessionId).basename(targetPath, ext);
  for (let i = 1; i < 1000; i++) {
    const candidate = joinSessionPath(sessionId, dir, `${base} (${i})${ext}`);
    const exists = await inspect(sessionId, candidate);
    if (!exists) return candidate;
  }
  throw new Error('无法找到可用的文件名');
}

export function decide(internal: InternalJob | undefined, action: ConflictAction, applyToAll: boolean,
  broadcastJob: Broadcast): boolean {
  if (!internal || !internal.conflictWaiter) return false;
  if (action === 'merge' && !internal.job.conflict?.directories) return false;
  if (action === 'overwrite' && internal.job.conflict?.directories && !internal.job.conflict.canReplace) return false;
  const waiter = internal.conflictWaiter;
  internal.conflictWaiter = undefined;
  internal.job.conflict = undefined;
  internal.job.status = 'queued';
  internal.slot!.resume();
  if (applyToAll && action !== 'merge') {
    internal.conflictPolicy = action;
  }
  broadcastJob(internal, true);
  waiter.resolve({ action, applyToAll });
  return true;
}
