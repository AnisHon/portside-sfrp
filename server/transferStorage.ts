import path from 'node:path';
import {
  createDirectory, createSessionReadStream, createSessionWriteStream, joinSessionPath,
  listDirectory, removeTransferEntry, renamePath, statPath,
} from './sessionManager.ts';

export const pathsFor = (id: string, local = path) => id === 'local' ? local : path.posix;

export function transferStorage(id: string) {
  const local = id === 'local';
  return {
    paths: pathsFor(id),
    capabilities: {
      atomicReplace: local ? 'native' : 'negotiate',
      permissions: local && process.platform === 'win32' ? 'limited' : 'posix',
      symlinks: 'inspect-only',
    } as const,
    stat: (file: string) => statPath(id, file, true),
    join: (dir: string, name: string) => joinSessionPath(id, dir, name),
    list: (dir: string) => listDirectory(id, dir),
    mkdir: (dir: string) => createDirectory(id, dir),
    read: (file: string, start = 0, end?: number) => createSessionReadStream(id, file, { start, end }),
    write: (file: string, mode?: number, start = 0) => createSessionWriteStream(id, file, true, mode, start),
    rename: (from: string, to: string, overwrite = false) => renamePath(id, from, to, { overwrite, transfer: true }),
    remove: (file: string, directory = false) => removeTransferEntry(id, file, directory),
  };
}
