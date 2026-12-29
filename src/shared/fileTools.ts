import type { FileEntry } from './types.ts';

export interface Location { sessionId: string; path: string }
export interface Change {
  relative: string;
  source: string;
  destination: string;
  action: 'add' | 'update' | 'conflict' | 'keep';
  size: number;
  hash?: string;
  previous?: string;
  directory?: boolean;
}
export interface RenamePair { from: string; to: string; size: number; mtime: number }

export function renamePairs(entries: FileEntry[], pattern: string, find: string, replacement: string) {
  return entries.map(({ path, name, kind, size, mtime }, i) => {
    const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const parts: Record<string, string> = {
      name: find ? stem.split(find).join(replacement) : stem,
      ext: dot > 0 ? name.slice(dot) : '',
      n: String(i + 1).padStart(3, '0'),
    };
    const next = pattern.replace(/\{(name|ext|n)\}/g, (_, key) => parts[key]);
    if (!next.trim() || next === '.' || next === '..' || /[\\/\0\r\n]/.test(next)) throw new Error('Invalid name');
    return { from: path, to: path.slice(0, -name.length) + next, size, mtime };
  }).filter(p => p.from !== p.to);
}

export function searchFilter(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const predicates: ((e: FileEntry) => boolean)[] = [];
  const words: string[] = [];
  for (const term of terms) {
    const size = /^size([<>])(\d+(?:\.\d+)?)([kmg]?)b?$/.exec(term);
    const date = /^(before|after):(\d{4}-\d\d-\d\d)$/.exec(term);
    if (size) {
      const bytes = Number(size[2]) * 1024 ** ['', 'k', 'm', 'g'].indexOf(size[3]);
      predicates.push(e => size[1] === '>' ? e.size > bytes : e.size < bytes);
    } else if (date && Number.isFinite(Date.parse(date[2]))) {
      const ms = Date.parse(date[2]);
      predicates.push(e => date[1] === 'before' ? e.mtime < ms : e.mtime >= ms);
    } else if (term.startsWith('ext:')) {
      const extensions = term.slice(4).split(',');
      predicates.push(e => extensions.includes(e.extension.toLowerCase()));
    } else if (/^type:(file|dir|link)$/.test(term)) {
      predicates.push(e => e.kind === (term === 'type:dir' ? 'directory' : term === 'type:link' ? 'symlink' : 'file'));
    } else words.push(term);
  }
  const needle = words.join(' ');
  return (entry: FileEntry) => entry.name.toLowerCase().includes(needle) && predicates.every(test => test(entry));
}
