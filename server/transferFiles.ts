import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import type { FileEntry } from '../src/shared/types.ts';
import { pathsFor, transferStorage } from './transferStorage.ts';
import { assertAuthorizedMutation, editArtifact, getActiveWriteGrant } from './safetyLock.ts';

export { pathsFor } from './transferStorage.ts';

export const inspect = (id: string, file: string) => transferStorage(id).stat(file);

export function unchanged(a: FileEntry | null, b: FileEntry | null) {
  return a === b || Boolean(a && b && a.kind === b.kind && a.size === b.size && a.mtime === b.mtime
    && a.symlinkTarget === b.symlinkTarget);
}

export async function hashFile(id: string, file: string, signal: AbortSignal, wait?: (bytes: number) => Promise<void>) {
  const hash = crypto.createHash('sha256');
  await pipeline(transferStorage(id).read(file), new Transform({
    transform(chunk, _, done) {
      if (wait) wait(id === 'local' ? 0 : chunk.length).then(() => done(null, chunk), done);
      else done(null, chunk);
    },
  }), hash, { signal });
  return hash.digest('hex');
}

// Standard SFTP servers may reject replacing an existing destination.
// Keep the old entry under a unique name until the new one is in place.
export async function publish(id: string, from: string, to: string, existing: FileEntry | null,
  signal: AbortSignal, staged = false) {
  const storage = transferStorage(id);
  const current = await inspect(id, to);
  if (!unchanged(current, existing)) throw new Error(`目标已变化，已停止替换：${to}`);
  signal.throwIfAborted();
  if (!existing && staged && id === 'local') {
    assertAuthorizedMutation('write', id, to);
    await fs.promises.link(from, to);
    await storage.remove(from);
    return;
  }
  if (!existing || existing.kind !== 'directory') {
    try {
      await storage.rename(from, to, !!existing);
      return;
    } catch (error) {
      if (!existing || storage.capabilities.atomicReplace === 'native' || !unchanged(existing, await inspect(id, to))) throw error;
    }
  }
  signal.throwIfAborted();
  const backup = getActiveWriteGrant()?.operation === 'write' ? editArtifact(id, to, true)
    : pathsFor(id).join(pathsFor(id).dirname(to), '.portside-backup-' + crypto.randomUUID());
  await storage.rename(to, backup);
  try {
    await storage.rename(from, to);
  } catch (error) {
    try {
      if (await inspect(id, to)) throw error;
      await storage.rename(backup, to);
    } catch {
      throw new Error(`替换失败，原内容备份在 ${backup}`);
    }
    throw error;
  }
  if (existing.kind === 'directory') return backup;
  await storage.remove(backup);
}

export interface Checkpoint {
  source: string;
  destination: string;
  size: number;
  mtime: number;
  part: string;
}

export interface StageControl {
  source: string;
  mtime: number;
  previous?: Checkpoint;
  save: (point?: Checkpoint) => void;
  wait: (bytes?: number) => Promise<void>;
  resumed: (bytes: number) => void;
}

export async function stageFile(id: string, destination: string, existing: FileEntry | null,
  size: number, open: (start?: number, end?: number) => Readable, signal: AbortSignal,
  progress: (bytes: number) => void, control?: StageControl, expectedHash?: string, sourceHash?: string) {
  if (existing && existing.kind !== 'file') throw new Error(`无法用文件覆盖目录或链接：${destination}`);
  const storage = transferStorage(id);
  const paths = storage.paths;
  const dir = paths.dirname(destination);
  const hash = crypto.createHash('sha256');
  let written = 0;
  let created = false;
  let tmp = getActiveWriteGrant()?.operation === 'write' ? editArtifact(id, destination) : paths.join(dir, '.portside-' + crypto.randomUUID() + '.part');
  signal.throwIfAborted();
  const point = control?.previous;
  if (control && point && point.source === control.source && point.destination === destination &&
      point.mtime === control.mtime && point.size === size && paths.dirname(point.part) === dir &&
      /^\.portside-[a-f0-9-]{36}\.part$/.test(paths.basename(point.part))) {
    const part = await storage.stat(point.part);
    if (part?.kind === 'file' && part.size > 0 && part.size <= size) {
      // Re-read the entire prefix. A saved byte count alone is never proof of identity.
      const prefix = crypto.createHash('sha256');
      for await (const chunk of open(0, part.size - 1)) {
        await control.wait(chunk.length);
        prefix.update(chunk);
      }
      if (prefix.copy().digest('hex') === await hashFile(id, point.part, signal, control.wait) &&
          unchanged(part, await storage.stat(point.part))) {
        tmp = point.part;
        written = part.size;
        created = true;
        return writeRemaining(prefix);
      }
    }
  }
  return writeRemaining(hash);

  async function writeRemaining(digest: ReturnType<typeof crypto.createHash>) {
    await control?.wait();
    signal.throwIfAborted();
    if (written) {
      control?.resumed(written);
      progress(written);
    }
    const source = open(written);
    try {
      const sink = storage.write(tmp, existing ? existing.mode & 0o777 : undefined, written);
      sink.once('open', () => {
        created = true;
        if (control) control.save({ part: tmp, source: control.source, destination, size, mtime: control.mtime });
      });

      await pipeline(source, new Transform({
        transform(chunk, _, done) {
          const push = () => {
            written += chunk.length;
            digest.update(chunk);
            progress(chunk.length);
            done(null, chunk);
          };
          if (control) control.wait(chunk.length).then(push, done);
          else push();
        },
      }), sink, { signal });
      const staged = await storage.stat(tmp);
      if (written !== size || staged?.kind !== 'file' || staged.size !== size) {
        throw new Error('文件长度不一致，已停止替换');
      }
      const expected = digest.digest('hex');
      if (sourceHash && expected !== sourceHash) throw new Error('源文件已变化，请重新比较');
      if (await hashFile(id, tmp, signal, control?.wait) !== expected) throw new Error('SHA-256 校验失败');
      await control?.wait();
      if (!unchanged(staged, await storage.stat(tmp))) throw new Error('临时文件已变化，已停止替换');
      if (expectedHash && (await hashFile(id, destination, signal)) !== expectedHash) throw new Error('EDIT_CONFLICT');
      await publish(id, tmp, destination, existing, signal, true);
      control?.save();
      return expected;
    } catch (error) {
      source.destroy();
      if (created && (!control || signal.aborted || written >= size)) {
        await storage.remove(tmp).catch(() => {});
        control?.save();
      }
      throw error;
    }
  }
}
