import type { Change, Location, RenamePair } from '../src/shared/fileTools.ts';
import { hashFile, stageFile } from './transferFiles.ts';
import { transferStorage } from './transferStorage.ts';
import { strictCanonicalMutationPath } from './safetyLock.ts';

function special(entry: { kind: string; mode: number }) {
  const type = entry.mode & 0o170000;
  return entry.kind === 'symlink' || (entry.kind === 'file' && type !== 0 && type !== 0o100000);
}

async function checkParents(root: Location, file: string) {
  const store = transferStorage(root.sessionId);
  const base = strictCanonicalMutationPath(root.sessionId, root.path);
  let parent = store.paths.dirname(file);
  for (let depth = 0; depth <= 64; depth++) {
    if ((await store.stat(parent))?.kind !== 'directory') break;
    if (parent === base) return;
    parent = store.paths.dirname(parent);
  }
  throw new Error('父目录已变化，请重新比较');
}

export async function compareTrees(left: Location, right: Location, signal: AbortSignal) {
  const src = transferStorage(left.sessionId);
  const dst = transferStorage(right.sessionId);
  const a = strictCanonicalMutationPath(left.sessionId, left.path);
  const b = strictCanonicalMutationPath(right.sessionId, right.path);
  if (left.sessionId === right.sessionId) {
    for (const rel of [src.paths.relative(a,b), src.paths.relative(b,a)]) {
      if (!rel || (!src.paths.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + src.paths.sep))) {
        throw new Error('同步目录不能相同或相互包含');
      }
    }
  }
  const changes: Change[] = [];
  let scanned = 0;
  async function visit(from: string, to: string, prefix: string, exists: boolean) {
    signal.throwIfAborted();
    if ((await src.stat(from))?.kind !== 'directory' || (exists && (await dst.stat(to))?.kind !== 'directory')) {
      throw new Error('目录已变化，请重新比较');
    }
    const targets = new Map((exists ? (await dst.list(to)).entries : []).map(e => [e.name, e]));
    for (const entry of (await src.list(from)).entries) {
      signal.throwIfAborted();
      if (entry.name === '.portside-trash' || /^\.portside-.*\.part$/.test(entry.name)) continue;
      if (++scanned > 10000 || prefix.split('/').length > 64) throw new Error('请选取更小的目录进行比较');
      const old = targets.get(entry.name);
      targets.delete(entry.name);
      const relative = prefix + entry.name;
      const destination = dst.join(to, entry.name);
      const info = { relative, source: entry.path, destination, size: entry.size };
      if (special(entry) || (old && (special(old) || old.kind !== entry.kind)) || /[\\/]/.test(entry.name)) {
        changes.push({ ...info, action: 'conflict' });
      } else if (entry.kind === 'directory') {
        if (!old) changes.push({ ...info, action: 'add', directory: true });
        await visit(entry.path, destination, relative + '/', !!old);
      } else {
        const hash = await hashFile(left.sessionId, entry.path, signal);
        const previous = old ? await hashFile(right.sessionId, destination, signal) : undefined;
        if (hash !== previous) changes.push({ ...info, hash, previous, action: old ? 'update' : 'add' });
      }
    }
    for (const entry of targets.values()) {
      if (++scanned > 10000) throw new Error('请选取更小的目录进行比较');
      if (entry.name !== '.portside-trash') changes.push({ action: 'keep', source: '', destination: entry.path,
        relative: prefix + entry.name, size: entry.size });
    }
  }
  await visit(a, b, '', true);
  return changes;
}

export async function applyChanges(left: Location, right: Location, changes: Change[], signal: AbortSignal) {
  const src = transferStorage(left.sessionId);
  const dst = transferStorage(right.sessionId);
  for (const row of changes) {
    signal.throwIfAborted();
    if (row.action !== 'add' && row.action !== 'update') continue;
    await Promise.all([checkParents(left, row.source), checkParents(right, row.destination)]);
    const old = await dst.stat(row.destination);
    const source = await src.stat(row.source);
    if (row.directory && !old && source?.kind === 'directory') {
      await dst.mkdir(row.destination);
      continue;
    }
    if (source?.kind !== 'file' || special(source) || (old && special(old)) || source.size !== row.size || (old ? old.kind !== 'file' || !row.previous : !!row.previous)) {
      throw new Error('文件已变化，请重新比较');
    }
    await stageFile(right.sessionId, row.destination, old, row.size, () => src.read(row.source),
      signal, () => {}, undefined, row.previous, row.hash);
  }
}

export async function organize(id: string, pairs: RenamePair[]) {
  const store = transferStorage(id);
  const { dirname, join, basename } = store.paths;
  const seen = new Set<string>();
  for (const pair of pairs) {
    const { from, to } = pair;
    const parent = dirname(from);
    const next = dirname(to);
    const trash = join(parent, '.portside-trash');
    if (parent !== next && next !== trash && parent !== join(next, '.portside-trash')) throw new Error('不支持跨目录重命名');
    if ([from, to].some(p => p !== strictCanonicalMutationPath(id, p) || seen.has(p) || basename(p) === '.portside-trash')) {
      throw new Error('名称重复或路径无效');
    }
    seen.add(from);
    seen.add(to);
    if (parent !== next) {
      const bin = await store.stat(next === trash ? next : parent);
      if (bin && bin.kind !== 'directory') throw new Error('回收站目录无效');
    }
    const entry = await store.stat(from);
    if (!entry || entry.mtime !== pair.mtime || entry.size !== pair.size || await store.stat(to)) {
      throw new Error('文件已变化或目标已存在：' + to);
    }
  }
  const undo: RenamePair[] = [];
  try {
    for (const pair of pairs) {
      const { from, to } = pair;
      const bin = dirname(to);
      if (bin === join(dirname(from), '.portside-trash') && !await store.stat(bin)) await store.mkdir(bin);
      if ((await store.stat(bin))?.kind !== 'directory' || (await store.stat(dirname(from)))?.kind !== 'directory') {
        throw new Error('目录已变化');
      }
      const entry = await store.stat(from);
      if (!entry || entry.mtime !== pair.mtime || entry.size !== pair.size || await store.stat(to)) throw new Error('路径已变化');
      await store.rename(from, to);
      undo.unshift({ ...pair, from: to, to: from });
    }
    return undo;
  } catch (error) {
    for (const pair of undo) {
      if (await store.stat(pair.to)) throw new Error('回滚冲突，文件保留在 ' + pair.from);
      await store.rename(pair.from, pair.to);
    }
    throw error;
  }
}
