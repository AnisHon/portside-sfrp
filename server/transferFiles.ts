import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import type { FileEntry } from '../src/shared/types.ts';
import {
  createSessionReadStream, createSessionWriteStream, removeTransferEntry, renamePath, statPath,
} from './sessionManager.ts';
import { assertAuthorizedMutation } from './safetyLock.ts';

export const pathsFor = (id: string, local = path) => id === 'local' ? local : path.posix;
export const inspect = (id: string, file: string) => statPath(id, file, true);

export function unchanged(a: FileEntry | null, b: FileEntry | null) {
  return a === b || Boolean(a && b && a.kind === b.kind && a.size === b.size && a.mtime === b.mtime
    && a.symlinkTarget === b.symlinkTarget);
}

export async function hashFile(id: string, file: string, signal: AbortSignal) {
  const hash = crypto.createHash('sha256');
  await pipeline(createSessionReadStream(id, file), hash, { signal });
  return hash.digest('hex');
}

// Standard SFTP servers may reject replacing an existing destination.
// Keep the old entry under a unique name until the new one is in place.
export async function publish(id: string, from: string, to: string, existing: FileEntry | null,
  signal: AbortSignal, staged = false) {
  const current = await inspect(id, to);
  if (!unchanged(current, existing)) throw new Error(`目标已变化，已停止替换：${to}`);
  signal.throwIfAborted();
  if (!existing && staged && id === 'local') {
    assertAuthorizedMutation('write', id, to);
    await fs.promises.link(from, to);
    await removeTransferEntry(id, from);
    return;
  }
  if (!existing || existing.kind !== 'directory') {
    try {
      await renamePath(id, from, to, { overwrite: !!existing, transfer: true });
      return;
    } catch (error) {
      if (!existing || id === 'local' || !unchanged(existing, await inspect(id, to))) throw error;
    }
  }
  signal.throwIfAborted();
  const backup = pathsFor(id).join(pathsFor(id).dirname(to), '.portside-backup-' + crypto.randomUUID());
  await renamePath(id, to, backup, { transfer: true });
  try {
    await renamePath(id, from, to, { transfer: true });
  } catch (error) {
    try {
      if (await inspect(id, to)) throw error;
      await renamePath(id, backup, to, { transfer: true });
    } catch {
      throw new Error(`替换失败，原内容备份在 ${backup}`);
    }
    throw error;
  }
  if (existing.kind === 'directory') return backup;
  await removeTransferEntry(id, backup);
}

export async function stageFile(id: string, destination: string, existing: FileEntry | null,
  size: number, open: () => Readable, signal: AbortSignal, progress: (bytes: number) => void) {
  if (existing && existing.kind !== 'file') throw new Error(`无法用文件覆盖目录或链接：${destination}`);
  const paths = pathsFor(id);
  const tmp = paths.join(paths.dirname(destination), '.portside-' + crypto.randomUUID() + '.part');
  const hash = crypto.createHash('sha256');
  let written = 0;
  let created = false;
  signal.throwIfAborted();
  const source = open();
  try {
    const sink = createSessionWriteStream(id, tmp, true, existing ? existing.mode & 0o777 : undefined);
    sink.once('open', () => { created = true; });
    await pipeline(source, new Transform({
      transform(chunk, _, done) {
        written += chunk.length;
        hash.update(chunk);
        progress(chunk.length);
        done(null, chunk);
      },
    }), sink, { signal });
    const staged = await inspect(id, tmp);
    if (written !== size || staged?.kind !== 'file' || staged.size !== size) {
      throw new Error('文件长度不一致，已停止替换');
    }
    await publish(id, tmp, destination, existing, signal, true);
    return hash.digest('hex');
  } catch (error) {
    source.destroy();
    if (created) await removeTransferEntry(id, tmp).catch(() => {});
    throw error;
  }
}
