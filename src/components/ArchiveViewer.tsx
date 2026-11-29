import {
  Archive,
  ChevronRight,
  Download,
  File as FileIconLucide,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderUp,
  Loader2,
  Lock,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import type {
  ArchiveEntry,
  ArchiveEntryPreviewResponse,
  ArchiveInspectMethod,
  ArchiveListResponse,
} from '../shared/types';
import { formatBytes, formatDateTime } from '../utils/format';
import { CodeViewer } from './CodeViewer';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ArchiveViewerProps {
  sessionId: string;
  archivePath: string;
  archiveName: string;
  darkMode: boolean;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface VirtualNode {
  path: string; // normalized relative path without leading/trailing slash
  name: string;
  kind: 'file' | 'directory' | 'symlink';
  size: number;
  compressedSize?: number;
  mtime?: number;
  encrypted?: boolean;
  entry?: ArchiveEntry;
}

function normalizeEntryPath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function pickEntryIcon(node: VirtualNode) {
  if (node.kind === 'directory') {
    return <Folder size={15} className="text-blue-500 fill-blue-500/15 shrink-0" />;
  }
  const lower = node.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(lower)) {
    return <FileImage size={15} className="text-pink-500 shrink-0" />;
  }
  if (/\.(md|markdown|mdx|txt|log)$/i.test(lower)) {
    return <FileText size={15} className="text-sky-600 dark:text-sky-400 shrink-0" />;
  }
  if (/\.(zip|tar|gz|tgz|bz2|xz|7z|rar|jar|whl)$/i.test(lower)) {
    return <FileArchive size={15} className="text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  if (
    /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|h|hpp|cs|rb|php|sh|bash|zsh|json|yaml|yml|toml|xml|html|css|scss|sql|conf|ini)$/i.test(
      lower
    )
  ) {
    return <FileCode2 size={15} className="text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  return <FileIconLucide size={15} className="text-slate-400 shrink-0" />;
}

export function ArchiveViewer({
  sessionId,
  archivePath,
  archiveName,
  darkMode,
  onNotify,
}: ArchiveViewerProps) {
  const { t } = useI18n();
  const [listing, setListing] = useState<ArchiveListResponse | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [currentDir, setCurrentDir] = useState('');
  const [filterText, setFilterText] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<ArchiveEntry | null>(null);

  const [entryPreview, setEntryPreview] = useState<ArchiveEntryPreviewResponse | null>(null);
  const [loadingEntry, setLoadingEntry] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const entrySeqRef = useRef(0);

  useEffect(() => {
    const seq = ++listSeqRef.current;
    setLoadingList(true);
    setListError(null);
    setListing(null);
    setCurrentDir('');
    setFilterText('');
    setSelectedEntry(null);
    setEntryPreview(null);
    setEntryError(null);

    api
      .listArchive(sessionId, archivePath)
      .then((res) => {
        if (seq !== listSeqRef.current) return;
        setListing(res);
      })
      .catch((err) => {
        if (seq !== listSeqRef.current) return;
        setListError(err instanceof Error ? err.message : t('archiveViewer.loadFailed'));
      })
      .finally(() => {
        if (seq === listSeqRef.current) setLoadingList(false);
      });
  }, [sessionId, archivePath, t]);

  useEffect(() => {
    if (!selectedEntry) {
      setEntryPreview(null);
      setEntryError(null);
      return;
    }
    if (selectedEntry.encrypted) {
      setEntryPreview(null);
      setEntryError(t('archiveViewer.encryptedEntry'));
      return;
    }

    const seq = ++entrySeqRef.current;
    setLoadingEntry(true);
    setEntryError(null);

    api
      .previewArchiveEntry(sessionId, archivePath, selectedEntry.path)
      .then((res) => {
        if (seq !== entrySeqRef.current) return;
        setEntryPreview(res);
      })
      .catch((err) => {
        if (seq !== entrySeqRef.current) return;
        setEntryPreview(null);
        setEntryError(err instanceof Error ? err.message : t('archiveViewer.entryLoadFailed'));
      })
      .finally(() => {
        if (seq === entrySeqRef.current) setLoadingEntry(false);
      });
  }, [sessionId, archivePath, selectedEntry, t]);

  // Build directory map (synthesizing missing parent folders if archive only listed leaf files)
  const dirChildrenMap = useMemo(() => {
    const map = new Map<string, Map<string, VirtualNode>>();
    const ensureDir = (dirPath: string) => {
      if (!map.has(dirPath)) map.set(dirPath, new Map());
      return map.get(dirPath)!;
    };
    ensureDir('');

    if (!listing) return map;

    for (const rawEntry of listing.entries) {
      const norm = normalizeEntryPath(rawEntry.path);
      if (!norm) continue;
      const parts = norm.split('/').filter(Boolean);
      if (parts.length === 0) continue;

      // Synthesize parent folders
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        const parent = acc;
        const part = parts[i];
        acc = acc ? `${acc}/${part}` : part;
        const parentBucket = ensureDir(parent);
        if (!parentBucket.has(part)) {
          parentBucket.set(part, {
            path: acc,
            name: part,
            kind: 'directory',
            size: 0,
          });
        }
        ensureDir(acc);
      }

      const parentPath = parts.slice(0, -1).join('/');
      const leafName = parts[parts.length - 1];
      const bucket = ensureDir(parentPath);

      if (rawEntry.kind === 'directory') {
        ensureDir(norm);
        const existing = bucket.get(leafName);
        bucket.set(leafName, {
          path: norm,
          name: leafName,
          kind: 'directory',
          size: existing?.size ?? 0,
          mtime: rawEntry.mtime ?? existing?.mtime,
          entry: rawEntry,
        });
      } else {
        bucket.set(leafName, {
          path: norm,
          name: leafName,
          kind: rawEntry.kind,
          size: rawEntry.size,
          compressedSize: rawEntry.compressedSize,
          mtime: rawEntry.mtime,
          encrypted: rawEntry.encrypted,
          entry: rawEntry,
        });
      }
    }

    return map;
  }, [listing]);

  const displayedNodes = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (q && listing) {
      // Flat search across all archive entries
      const matches: VirtualNode[] = [];
      for (const e of listing.entries) {
        const norm = normalizeEntryPath(e.path);
        if (!norm) continue;
        if (norm.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)) {
          matches.push({
            path: norm,
            name: e.name,
            kind: e.kind,
            size: e.size,
            compressedSize: e.compressedSize,
            mtime: e.mtime,
            encrypted: e.encrypted,
            entry: e,
          });
        }
      }
      return matches.sort((a, b) => {
        if (a.kind === 'directory' && b.kind !== 'directory') return -1;
        if (a.kind !== 'directory' && b.kind === 'directory') return 1;
        return a.path.localeCompare(b.path);
      });
    }

    const bucket = dirChildrenMap.get(currentDir);
    if (!bucket) return [];
    return Array.from(bucket.values()).sort((a, b) => {
      if (a.kind === 'directory' && b.kind !== 'directory') return -1;
      if (a.kind !== 'directory' && b.kind === 'directory') return 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [filterText, listing, dirChildrenMap, currentDir]);

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [];
    const parts = currentDir.split('/').filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const methodLabel = (method: ArchiveInspectMethod) => {
    switch (method) {
      case 'zip-range-index':
        return t('archiveViewer.methodZipRange');
      case 'remote-stdout-stream':
        return t('archiveViewer.methodRemoteStdout');
      default:
        return t('archiveViewer.methodStreamParse');
    }
  };

  const triggerMemberDownload = (entry: ArchiveEntry) => {
    const url = api.getArchiveEntryStreamUrl(sessionId, archivePath, entry.path, true);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const ratioPct =
    listing && listing.totalUncompressedSize > 0 && listing.archiveSize > 0
      ? Math.max(
          0,
          Math.min(
            99,
            Math.round((1 - listing.archiveSize / listing.totalUncompressedSize) * 100)
          )
        )
      : null;

  if (loadingList) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <Loader2 size={15} className="animate-spin text-blue-500" />
        <span>{t('archiveViewer.loadingIndex')}</span>
      </div>
    );
  }

  if (listError || !listing) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center">
        <Archive size={30} className="text-red-500/80 mb-2.5" />
        <div className="text-xs text-red-600 dark:text-red-400 max-w-md">
          {listError || t('archiveViewer.loadFailed')}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#131720] overflow-hidden">
      {/* Top Engine Summary + Filter Strip */}
      <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-[#F7F9FC] dark:bg-[#171B24] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-300 min-w-0">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/70 text-blue-700 dark:text-blue-300 font-mono text-[11px] font-medium uppercase shrink-0">
            <Archive size={11.5} />
            {listing.format}
          </span>
          <span className="inline-flex items-center gap-1 text-[11.5px] text-emerald-700 dark:text-emerald-400 truncate">
            <Sparkles size={12} className="shrink-0" />
            <span className="truncate">{methodLabel(listing.method)}</span>
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            |
          </span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {t('archiveViewer.entriesCount', { count: listing.totalEntries })}
          </span>
          {listing.totalUncompressedSize > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums whitespace-nowrap text-slate-500 dark:text-slate-400">
                {formatBytes(listing.archiveSize)} → {formatBytes(listing.totalUncompressedSize)}
                {ratioPct !== null && ratioPct > 0
                  ? ` (${t('archiveViewer.compressionRatio', { pct: ratioPct })})`
                  : ''}
              </span>
            </>
          )}
        </div>

        {/* Inline archive filter */}
        <div className="relative w-56 shrink-0">
          <Search
            size={12.5}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t('archiveViewer.searchPlaceholder')}
            className="w-full h-7 pl-7 pr-6 rounded-md bg-white dark:bg-[#11141B] border border-slate-300/90 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-blue-500"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {listing.truncated && (
        <div className="px-4 py-1.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/50 text-[11.5px] text-amber-800 dark:text-amber-300 shrink-0">
          {t('archiveViewer.truncatedNotice', { count: listing.entries.length })}
        </div>
      )}

      {/* Split Workspace: Left Archive Browser / Right Inline Member Preview */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Pane: Virtual Archive Tree */}
        <div className="w-[44%] min-w-[290px] max-w-[440px] border-r border-slate-200 dark:border-slate-800 flex flex-col bg-white dark:bg-[#151821] overflow-hidden">
          {/* Breadcrumbs */}
          {!filterText.trim() && (
            <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#13161E] flex items-center gap-1 text-[11.5px] overflow-x-auto shrink-0">
              <button
                type="button"
                onClick={() => setCurrentDir('')}
                className={`px-1.5 py-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer ${
                  currentDir === ''
                    ? 'font-semibold text-slate-900 dark:text-slate-100'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {archiveName}
              </button>
              {breadcrumbs.map((crumb, idx) => (
                <div key={crumb.path} className="flex items-center gap-1 shrink-0">
                  <ChevronRight size={11.5} className="text-slate-400" />
                  <button
                    type="button"
                    onClick={() => setCurrentDir(crumb.path)}
                    className={`px-1.5 py-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer ${
                      idx === breadcrumbs.length - 1
                        ? 'font-semibold text-slate-900 dark:text-slate-100'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {crumb.name}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Member List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
            {!filterText.trim() && currentDir !== '' && (
              <button
                type="button"
                onClick={() => {
                  const parts = currentDir.split('/').filter(Boolean);
                  parts.pop();
                  setCurrentDir(parts.join('/'));
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-left text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 cursor-pointer"
              >
                <FolderUp size={15} className="text-slate-400 shrink-0" />
                <span className="font-mono">{t('archiveViewer.parentDir')}</span>
              </button>
            )}

            {displayedNodes.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                {t('archiveViewer.emptyDir')}
              </div>
            ) : (
              displayedNodes.map((node) => {
                const isSelected = selectedEntry && normalizeEntryPath(selectedEntry.path) === node.path;
                return (
                  <div
                    key={node.path}
                    onClick={() => {
                      if (node.kind === 'directory') {
                        setFilterText('');
                        setCurrentDir(node.path);
                      } else if (node.entry) {
                        setSelectedEntry(node.entry);
                      }
                    }}
                    className={`group px-3 py-2 flex items-center gap-2 text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/90 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    {pickEntryIcon(node)}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{node.name}</span>
                        {node.encrypted && (
                          <Lock
                            size={11}
                            className={isSelected ? 'text-amber-200 shrink-0' : 'text-amber-500 shrink-0'}
                          />
                        )}
                      </div>
                      {filterText.trim() && node.path !== node.name && (
                        <div
                          className={`truncate text-[10.5px] font-mono ${
                            isSelected ? 'text-blue-100' : 'text-slate-400'
                          }`}
                        >
                          {node.path}
                        </div>
                      )}
                    </div>
                    <span
                      className={`text-[11px] font-mono tabular-nums shrink-0 ${
                        isSelected ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {node.kind === 'directory' ? t('archiveViewer.folderTag') : formatBytes(node.size)}
                    </span>
                    {node.kind !== 'directory' && node.entry && !node.encrypted && (
                      <button
                        type="button"
                        title={t('archiveViewer.downloadMember')}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (node.entry) triggerMemberDownload(node.entry);
                        }}
                        className={`p-1 rounded opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer shrink-0 ${
                          isSelected
                            ? 'hover:bg-blue-700 text-white opacity-100'
                            : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-300'
                        }`}
                      >
                        <Download size={12.5} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Pane: On-Demand Single-Member Preview */}
        <div className="flex-1 min-w-0 flex flex-col bg-[#FAFBFD] dark:bg-[#11141B] overflow-hidden">
          {!selectedEntry ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center">
              <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-center mb-3 text-slate-400">
                <Archive size={20} />
              </div>
              <div className="text-xs font-medium text-slate-700 dark:text-slate-200 mb-1">
                {t('archiveViewer.selectPromptTitle')}
              </div>
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400 max-w-sm leading-relaxed">
                {t('archiveViewer.selectPromptHint')}
              </div>
            </div>
          ) : (
            <>
              {/* Member Preview Sub-Header */}
              <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#161A23] flex items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono truncate">
                    {normalizeEntryPath(selectedEntry.path)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums flex items-center gap-2 mt-0.5">
                    <span>{formatBytes(selectedEntry.size)}</span>
                    {selectedEntry.compressedSize !== undefined && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('archiveViewer.colCompressed')}: {formatBytes(selectedEntry.compressedSize)}
                        </span>
                      </>
                    )}
                    {selectedEntry.mtime && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatDateTime(selectedEntry.mtime)}</span>
                      </>
                    )}
                  </div>
                </div>
                {!selectedEntry.encrypted && (
                  <button
                    type="button"
                    onClick={() => triggerMemberDownload(selectedEntry)}
                    className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download size={12.5} />
                    {t('archiveViewer.downloadMember')}
                  </button>
                )}
              </div>

              {/* Member Preview Body */}
              <div className="flex-1 min-h-0 overflow-auto">
                {loadingEntry ? (
                  <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 size={14} className="animate-spin text-blue-500" />
                    <span>{t('archiveViewer.loadingEntry')}</span>
                  </div>
                ) : entryError ? (
                  <div className="h-full flex flex-col items-center justify-center p-6 text-center gap-2">
                    <div className="text-xs text-red-600 dark:text-red-400 max-w-md">{entryError}</div>
                    {!selectedEntry.encrypted && (
                      <button
                        type="button"
                        onClick={() => {
                          onNotify(t('archiveViewer.downloadMember'));
                          triggerMemberDownload(selectedEntry);
                        }}
                        className="mt-1 px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {t('archiveViewer.downloadMember')}
                      </button>
                    )}
                  </div>
                ) : !entryPreview ? null : (
                  <>
                    {entryPreview.truncated && (
                      <div className="px-4 py-1.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/50 text-[11.5px] text-amber-800 dark:text-amber-300">
                        {t('archiveViewer.truncatedPreview', { size: formatBytes(entryPreview.size) })}
                      </div>
                    )}
                    {entryPreview.kind === 'image' && entryPreview.streamUrl ? (
                      <div className="h-full flex items-center justify-center p-6">
                        <img
                          src={entryPreview.streamUrl}
                          alt={entryPreview.name}
                          referrerPolicy="no-referrer"
                          className="max-w-full max-h-full object-contain rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                        />
                      </div>
                    ) : entryPreview.kind === 'markdown' ? (
                      <div className="min-h-full bg-white dark:bg-[#141821]">
                        <MarkdownRenderer content={entryPreview.content ?? ''} darkMode={darkMode} />
                      </div>
                    ) : entryPreview.kind === 'binary' ? (
                      <div className="p-4">
                        <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-200 font-mono text-[11.5px] leading-5 overflow-x-auto">
                          {entryPreview.hexPreview || t('common.emptyFile')}
                        </pre>
                      </div>
                    ) : (
                      <div className="h-full">
                        <CodeViewer
                          code={entryPreview.content ?? ''}
                          language={entryPreview.language}
                        />
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
