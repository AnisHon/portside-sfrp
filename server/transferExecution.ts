import fs from 'node:fs';
import type { FileEntry } from '../src/shared/types.ts';
import type { Broadcast, InternalJob, startCopyOrMoveJob, startUploadBatchJob } from './transferManager.ts';
import { findAvailableName, waitForConflictDecision } from './transferConflicts.ts';
import { hashFile, publish, stageFile, unchanged, type StageControl } from './transferFiles.ts';
import { transferStorage } from './transferStorage.ts';

type Control = (item: InternalJob, source: string, mtime: number) => StageControl;

export async function executeTransfer(params: Parameters<typeof startCopyOrMoveJob>[0], internal: InternalJob,
  broadcastJob: Broadcast, stageControl: Control) {
  const { sourceSessionId: src, targetSessionId: dst, mode } = params;
  const input = transferStorage(src);
  const output = transferStorage(dst);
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
    await internal.slot!.checkpoint();
    const source = entry.path;
    const directory = entry.kind === 'directory';
    const paths = input.paths;
    if (src === dst) {
      const relative = paths.relative(source, dest);
      if (!relative) {
        if (moving) return;
        dest = await findAvailableName(dst, dest);
      } else if (directory && relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative)) {
        throw new Error('不能将目录传输到自身的子目录');
      }
    }
    let existing = await output.stat(dest);
    let merge = false;
    if (existing) {
      const bothDirs = directory && existing.kind === 'directory';
      const action = bothDirs && !root ? 'merge' : await waitForConflictDecision(
        internal, broadcastJob, source, dest, entry.size, existing.size, existing.mtime, bothDirs, nativeMove && bothDirs
      );
      await internal.slot!.checkpoint();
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
    await internal.slot!.checkpoint();
    if (nativeMove && !merge) {
      job.totalFiles++;
      const backup = await publish(dst, source, dest, existing, signal);
      if (backup) job.backups!.push(backup);
      job.filesCompleted++;
    } else if (directory) {
      if (!existing) await output.mkdir(dest);
      const { entries } = await input.list(source);
      for (const child of entries) {
        await transfer(child, output.join(dest, child.name), false);
      }
      if (moving) directories.push(source);
    } else {
      if (entry.kind !== 'file') throw new Error(`不能跨目录复制符号链接：${source}`);
      job.totalFiles++;
      job.totalBytes += entry.size;
      const digest = await stageFile(dst, dest, existing, entry.size,
        (start, end) => input.read(source, start, end), signal, bytes => {
          job.temporaryBytes = (job.temporaryBytes ?? 0) + bytes;
          job.bytesTransferred += bytes;
          broadcastJob(internal, false);
        }, stageControl(internal, source, entry.mtime));
      job.verifiedFiles = (job.verifiedFiles ?? 0) + 1;
      if (moving) verified.push({ entry, destination: dest, digest });
      job.filesCompleted++;
    }
    broadcastJob(internal, true);
  };

  for (const source of params.sourcePaths) {
    const entry = await input.stat(source);
    if (!entry) throw new Error(`源路径不存在：${source}`);
    await transfer(entry, output.join(params.targetDir, input.paths.basename(source)), true);
  }

  // Defer source deletion until the whole batch has copied successfully.
  for (const { entry, destination, digest } of verified) {
    const target = await output.stat(destination);
    if (target?.kind !== 'file' || !unchanged(entry, await input.stat(entry.path)) ||
        await hashFile(dst, destination, signal, bytes => internal.slot!.checkpoint(bytes)) !== digest ||
        await hashFile(src, entry.path, signal, bytes => internal.slot!.checkpoint(bytes)) !== digest) {
      throw new Error(`文件已变化，保留源文件：${entry.path}`);
    }
    await internal.slot!.checkpoint();
    if (!unchanged(entry, await input.stat(entry.path)) || !unchanged(target, await output.stat(destination))) {
      throw new Error(`文件已变化，保留源文件：${entry.path}`);
    }
    signal.throwIfAborted();
    await input.remove(entry.path);
  }
  for (const directory of directories) {
    await internal.slot!.checkpoint();
    if ((await input.list(directory)).entries.length) continue;
    await internal.slot!.checkpoint();
    await input.remove(directory, true);
  }
  signal.throwIfAborted();
}

export async function executeUpload(params: Parameters<typeof startUploadBatchJob>[0], internal: InternalJob,
  broadcastJob: Broadcast, stageControl: Control) {
  const output = transferStorage(params.targetSessionId);
  for (const file of params.files) {
    await internal.slot!.checkpoint();

    // Sanitize relative path segments to prevent directory traversal
    const segments = file.relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg && seg !== '.' && seg !== '..');
    if (segments.length === 0) continue;

    let currentDir = params.targetDir;
    for (let i = 0; i < segments.length - 1; i++) {
      currentDir = output.join(currentDir, segments[i]);
      await output.mkdir(currentDir);
    }

    const fileName = segments[segments.length - 1];
    let destPath = output.join(currentDir, fileName);

    const existing = await output.stat(destPath);
    if (existing) {
      const action = await waitForConflictDecision(
        internal, broadcastJob,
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
      file.size, (start, end) => fs.createReadStream(file.tempPath, { start, end }), internal.abortController.signal, bytes => {
        internal.job.temporaryBytes = (internal.job.temporaryBytes ?? 0) + bytes;
        internal.job.bytesTransferred += bytes;
        broadcastJob(internal, false);
      }, stageControl(internal, file.tempPath, (await fs.promises.stat(file.tempPath)).mtimeMs));
    internal.job.verifiedFiles = (internal.job.verifiedFiles ?? 0) + 1;
    internal.job.filesCompleted++;
    broadcastJob(internal, true);
  }

  internal.abortController.signal.throwIfAborted();
}
