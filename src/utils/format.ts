import { isDatabase, isOffice } from '../shared/office.ts';
import type { TranslateFn } from '../i18n';
import type { FileEntry, OpenMode } from '../shared/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${idx === 0 ? Math.round(val) : val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return '';
  return `${formatBytes(bps)}/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

export function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms) || !ms) return '—';
  const locale = document.documentElement.lang || navigator.language;
  let formatter = dateFormats.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
    dateFormats.set(locale, formatter);
  }
  return formatter.format(ms);
}

export function getParentPath(currentPath: string): string {
  if (!currentPath || currentPath === '/') return '/';
  const root = currentPath.match(/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\?)/)?.[0];
  if (root) {
    const clean = currentPath.replace(/\\+$/, '');
    const index = clean.lastIndexOf('\\');
    return index < root.length ? root : clean.slice(0, index);
  }
  const cleaned = currentPath.replace(/\/+$/, '');
  const idx = cleaned.lastIndexOf('/');
  if (idx <= 0) return '/';
  return cleaned.slice(0, idx);
}

export function getBaseName(p: string): string {
  if (!p || p === '/') return '/';
  const cleaned = p.replace(/\/+$/, '');
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function splitBreadcrumbs(currentPath: string): { label: string; path: string }[] {
  const norm = currentPath.startsWith('/') ? currentPath : '/' + currentPath;
  const parts = norm.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export function describeFileKind(entry: FileEntry, t?: TranslateFn): string {
  const tr = (key: Parameters<TranslateFn>[0], vars?: Record<string, string | number>, fallback?: string) =>
    t ? t(key, vars) : fallback || key;

  if (entry.kind === 'directory') return tr('fileKinds.folder', undefined, 'Folder');
  if (entry.kind === 'symlink') {
    return entry.symlinkIsDir
      ? tr('fileKinds.symlinkDir', undefined, 'Folder Symlink')
      : tr('fileKinds.symlink', undefined, 'Symlink');
  }
  const ext = entry.extension.toLowerCase();
  if (!ext) return tr('fileKinds.file', undefined, 'File');
  const upper = ext.toUpperCase();
  if (['md', 'markdown', 'mdx'].includes(ext)) return tr('fileKinds.markdown', undefined, 'Markdown Document');
  if (
    [
      'ts',
      'tsx',
      'mts',
      'cts',
      'js',
      'jsx',
      'mjs',
      'cjs',
      'py',
      'go',
      'rs',
      'c',
      'h',
      'cpp',
      'hpp',
      'java',
      'kt',
      'swift',
      'rb',
      'php',
      'sql',
      'sh',
      'bash',
      'zsh',
      'vue',
      'svelte',
    ].includes(ext)
  ) {
    return tr('fileKinds.code', { ext: upper }, `${upper} Source`);
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(ext)) {
    return tr('fileKinds.image', { ext: upper }, `${upper} Image`);
  }
  if (['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar', 'tgz', 'dmg', 'appimage'].includes(ext)) {
    return tr('fileKinds.archive', { ext: upper }, `${upper} Archive`);
  }
  if (['json', 'jsonc', 'yaml', 'yml', 'toml', 'conf', 'ini', 'env', 'xml', 'properties'].includes(ext)) {
    return tr('fileKinds.config', { ext: upper }, `${upper} Config`);
  }
  if (['txt', 'log', 'csv', 'tsv'].includes(ext)) {
    return tr('fileKinds.text', { ext: upper }, `${upper} Text`);
  }
  if (['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) {
    return tr('fileKinds.video', { ext: upper }, `${upper} Video`);
  }
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(ext)) {
    return tr('fileKinds.audio', { ext: upper }, `${upper} Audio`);
  }
  if (isOffice(ext)) return ext.startsWith('xls') ? tr('fileKinds.excel', undefined, 'Excel') : tr('fileKinds.word', undefined, 'Word');
  if (ext === 'pdf') return tr('fileKinds.pdf', undefined, 'PDF Document');
  return tr('fileKinds.generic', { ext: upper }, `${upper} File`);
}

export interface OpenModeOption {
  id: OpenMode;
  label: string;
  shortLabel: string;
  description: string;
}

export function getOpenModeOptions(t: TranslateFn): OpenModeOption[] {
  return [
    { id: 'markdown', label: t('openModes.markdownLabel'), shortLabel: t('openModes.markdownShort'), description: t('openModes.markdownDesc') },
    { id: 'code', label: t('openModes.codeLabel'), shortLabel: t('openModes.codeShort'), description: t('openModes.codeDesc') },
    { id: 'editor', label: t('openModes.editorLabel'), shortLabel: t('openModes.editorShort'), description: t('openModes.editorDesc') },
    { id: 'image', label: t('openModes.imageLabel'), shortLabel: t('openModes.imageShort'), description: t('openModes.imageDesc') },
    { id: 'media', label: t('openModes.mediaLabel'), shortLabel: t('openModes.mediaShort'), description: t('openModes.mediaDesc') },
    { id: 'office', label: t('openModes.officeLabel'), shortLabel: 'Office', description: t('openModes.officeDesc') },
    { id: 'pdf', label: t('openModes.pdfLabel'), shortLabel: t('openModes.pdfShort'), description: t('openModes.pdfDesc') },
    { id: 'archive', label: t('openModes.archiveLabel'), shortLabel: t('openModes.archiveShort'), description: t('openModes.archiveDesc') },
    { id: 'hex', label: t('openModes.hexLabel'), shortLabel: t('openModes.hexShort'), description: t('openModes.hexDesc') },
    { id: 'download', label: t('openModes.downloadLabel'), shortLabel: t('openModes.downloadShort'), description: t('openModes.downloadDesc') },
  ];
}

export function isArchiveEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.jar') ||
    lower.endsWith('.whl') ||
    lower.endsWith('.apk') ||
    lower.endsWith('.epub') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tar.bz2') ||
    lower.endsWith('.tbz2') ||
    lower.endsWith('.tar.xz') ||
    lower.endsWith('.txz') ||
    lower.endsWith('.7z') ||
    lower.endsWith('.rar')
  );
}

export function resolveEffectiveOpenMode(
  entry: FileEntry,
  prefs: import('../shared/types').FileOpenPreferences
): Exclude<import('../shared/types').OpenMode, 'auto'> {
  const ext = entry.extension.toLowerCase();
  const configured = ext ? prefs.extensionMap[ext] : undefined;
  if (configured && configured !== 'auto') {
    return configured;
  }
  if (isOffice(ext) || isDatabase(ext)) return 'office';
  if (isArchiveEntryName(entry.name)) return 'archive';
  if (['md', 'markdown', 'mdx'].includes(ext)) return 'markdown';
  if (entry.mimeType.startsWith('image/')) return 'image';
  if (entry.mimeType.startsWith('audio/') || entry.mimeType.startsWith('video/')) return 'media';
  if (entry.mimeType === 'application/pdf') return 'pdf';
  if (entry.mimeType.startsWith('text/') || entry.mimeType === 'application/json') {
    return prefs.fallbackTextMode;
  }
  return prefs.fallbackTextMode;
}

export type SortField = 'name' | 'size' | 'mtime' | 'kind' | 'permissions';
export type SortDirection = 'asc' | 'desc';

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortEntries(
  entries: FileEntry[],
  field: SortField,
  direction: SortDirection,
  foldersFirst = true,
  t?: TranslateFn
): FileEntry[] {
  const dirMul = direction === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (foldersFirst) {
      const aDir = a.kind === 'directory' || (a.kind === 'symlink' && a.symlinkIsDir);
      const bDir = b.kind === 'directory' || (b.kind === 'symlink' && b.symlinkIsDir);
      if (aDir !== bDir) return aDir ? -1 : 1;
    }
    let cmp = 0;
    switch (field) {
      case 'name':
        cmp = nameCollator.compare(a.name, b.name);
        break;
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'mtime':
        cmp = a.mtime - b.mtime;
        break;
      case 'kind':
        cmp = describeFileKind(a, t).localeCompare(describeFileKind(b, t));
        break;
      case 'permissions':
        cmp = a.octal.localeCompare(b.octal);
        break;
    }
    if (cmp === 0 && field !== 'name') {
      cmp = nameCollator.compare(a.name, b.name);
    }
    return cmp * dirMul;
  });
}

export function octalToModeBits(octalStr: string): {
  owner: { r: boolean; w: boolean; x: boolean };
  group: { r: boolean; w: boolean; x: boolean };
  other: { r: boolean; w: boolean; x: boolean };
  special: { suid: boolean; sgid: boolean; sticky: boolean };
} {
  const num = parseInt(octalStr.replace(/[^0-7]/g, '') || '0', 8) & 0o7777;
  return {
    owner: { r: Boolean(num & 0o400), w: Boolean(num & 0o200), x: Boolean(num & 0o100) },
    group: { r: Boolean(num & 0o040), w: Boolean(num & 0o020), x: Boolean(num & 0o010) },
    other: { r: Boolean(num & 0o004), w: Boolean(num & 0o002), x: Boolean(num & 0o001) },
    special: { suid: Boolean(num & 0o4000), sgid: Boolean(num & 0o2000), sticky: Boolean(num & 0o1000) },
  };
}

export function modeBitsToOctal(bits: ReturnType<typeof octalToModeBits>): string {
  let num = 0;
  if (bits.owner.r) num |= 0o400;
  if (bits.owner.w) num |= 0o200;
  if (bits.owner.x) num |= 0o100;
  if (bits.group.r) num |= 0o040;
  if (bits.group.w) num |= 0o020;
  if (bits.group.x) num |= 0o010;
  if (bits.other.r) num |= 0o004;
  if (bits.other.w) num |= 0o002;
  if (bits.other.x) num |= 0o001;
  if (bits.special.suid) num |= 0o4000;
  if (bits.special.sgid) num |= 0o2000;
  if (bits.special.sticky) num |= 0o1000;
  return num.toString(8).padStart(4, '0');
}
