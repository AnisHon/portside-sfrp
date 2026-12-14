import { memo } from 'react';
import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderSymlink,
  Link2,
  TerminalSquare,
} from 'lucide-react';
import type { FileEntry } from '../../shared/types';

interface FileIconProps {
  entry: FileEntry;
  size?: number;
  className?: string;
}

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'html', 'css', 'scss', 'sql', 'vue', 'svelte',
]);
const SHELL_EXTS = new Set(['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat']);
const CONFIG_EXTS = new Set(['json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'dmg', 'deb', 'rpm']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac']);
const TEXT_EXTS = new Set(['md', 'markdown', 'txt', 'log', 'rtf', 'pdf', 'doc', 'docx', 'docm']);
const SHEET_EXTS = new Set(['csv', 'tsv', 'xls', 'xlsx', 'xlsm']);

export const FileIcon = memo(function FileIcon({ entry, size = 18, className = '' }: FileIconProps) {
  const dimmed = entry.hidden ? 'opacity-65' : '';
  const combined = `shrink-0 ${dimmed} ${className}`;

  if (entry.kind === 'directory') {
    return <Folder size={size} className={`${combined} text-blue-500 dark:text-blue-400 fill-blue-500/15`} />;
  }

  if (entry.kind === 'symlink') {
    return entry.symlinkIsDir ? (
      <FolderSymlink size={size} className={`${combined} text-sky-500 dark:text-sky-400`} />
    ) : (
      <Link2 size={size} className={`${combined} text-sky-600 dark:text-sky-400`} />
    );
  }

  const ext = entry.extension.toLowerCase();
  if (SHELL_EXTS.has(ext)) {
    return <TerminalSquare size={size} className={`${combined} text-emerald-600 dark:text-emerald-400`} />;
  }
  if (CODE_EXTS.has(ext)) {
    return <FileCode2 size={size} className={`${combined} text-indigo-600 dark:text-indigo-400`} />;
  }
  if (CONFIG_EXTS.has(ext) || entry.name.startsWith('.env')) {
    return <FileJson size={size} className={`${combined} text-amber-600 dark:text-amber-400`} />;
  }
  if (IMAGE_EXTS.has(ext)) {
    return <FileImage size={size} className={`${combined} text-rose-500 dark:text-rose-400`} />;
  }
  if (VIDEO_EXTS.has(ext)) {
    return <FileVideo size={size} className={`${combined} text-violet-500 dark:text-violet-400`} />;
  }
  if (AUDIO_EXTS.has(ext)) {
    return <FileAudio size={size} className={`${combined} text-teal-600 dark:text-teal-400`} />;
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return <FileArchive size={size} className={`${combined} text-orange-600 dark:text-orange-400`} />;
  }
  if (SHEET_EXTS.has(ext)) {
    return <FileSpreadsheet size={size} className={`${combined} text-emerald-600 dark:text-emerald-400`} />;
  }
  if (TEXT_EXTS.has(ext)) {
    return <FileText size={size} className={`${combined} text-slate-500 dark:text-slate-400`} />;
  }

  return <File size={size} className={`${combined} text-slate-400 dark:text-slate-500`} />;
});
