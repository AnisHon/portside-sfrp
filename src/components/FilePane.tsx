import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  FolderOpen,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, extractDroppedFiles } from '../api/client';
import { useI18n } from '../i18n';
import type {
  FileEntry,
  OpenMode,
  SafetyPrepareRequest,
  SearchJob,
  SearchResultEntry,
  SessionInfo,
} from '../shared/types';
import {
  describeFileKind,
  formatBytes,
  formatDateTime,
  getOpenModeOptions,
  sortEntries,
  type SortField,
} from '../utils/format';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { FileIcon } from './FileIcon';
import { PaneToolbar } from './PaneToolbar';
import type { WorkspaceTab } from './TabBar';

export interface InternalDragPayload {
  type: 'portside-internal-drag';
  sourceSessionId: string;
  sourcePaths: string[];
}

interface FilePaneProps {
  paneId: 'primary' | 'secondary';
  isFocused: boolean;
  tab: WorkspaceTab;
  session: SessionInfo | undefined;
  refreshTick: number;
  selectedPaths: string[];
  cutPaths: string[];
  hasClipboard: boolean;
  focusPathSignal: number;
  focusSearchSignal: number;
  renameSignal: number;
  onFocusPane: () => void;
  onUpdateTab: (patch: Partial<WorkspaceTab>) => void;
  onNavigate: (nextPath: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoUp: () => void;
  onSelectPaths: (paths: string[]) => void;
  onOpenPreview: (entry: FileEntry, forcedMode?: OpenMode) => void;
  onOpenSettings: () => void;
  onOpenProperties: (entry: FileEntry) => void;
  onOpenChmod: (entries: FileEntry[]) => void;
  onCopy: (entries: FileEntry[]) => void;
  onCut: (entries: FileEntry[]) => void;
  onPaste: () => void;
  onDelete: (entries: FileEntry[]) => void;
  onNewFolder: () => void;
  onNewFile: () => void;
  onInternalDrop: (payload: InternalDragPayload, targetDir: string, copyMode: boolean) => void;
  onUploadFiles: (files: { file: File; relativePath: string }[], targetDir: string) => void;
  onDownloadEntries: (entries: FileEntry[]) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onEntriesChange?: (entries: FileEntry[]) => void;
  onMutated?: () => void;
  onRequestWriteAuth: (req: SafetyPrepareRequest) => Promise<string | null>;
  searchJobs: SearchJob[];
  onSearchStarted: (job: SearchJob) => void;
  onCancelSearch: (id: string) => void;
  registerSearchMatchListener: (
    jobId: string,
    cb: (matches: SearchResultEntry[]) => void
  ) => () => void;
}

const ROW_HEIGHT = 36;
const OVERSCAN = 14;

export function FilePane({
  paneId,
  isFocused,
  tab,
  session,
  refreshTick,
  selectedPaths,
  cutPaths,
  hasClipboard,
  focusPathSignal,
  focusSearchSignal,
  renameSignal,
  onFocusPane,
  onUpdateTab,
  onNavigate,
  onGoBack,
  onGoForward,
  onGoUp,
  onSelectPaths,
  onOpenPreview,
  onOpenSettings,
  onOpenProperties,
  onOpenChmod,
  onCopy,
  onCut,
  onPaste,
  onDelete,
  onNewFolder,
  onNewFile,
  onInternalDrop,
  onUploadFiles,
  onDownloadEntries,
  onNotify,
  onEntriesChange,
  onMutated,
  onRequestWriteAuth,
  searchJobs,
  onSearchStarted,
  onCancelSearch,
  registerSearchMatchListener,
}: FilePaneProps) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [searchResults, setSearchResults] = useState<SearchResultEntry[] | null>(null);
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragOverCanvas, setDragOverCanvas] = useState(false);
  const [dragOverFolderPath, setDragOverFolderPath] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry | null } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const lastClickedIndexRef = useRef<number>(-1);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const fileUploadRef = useRef<HTMLInputElement>(null);
  const folderUploadRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const requestSeqRef = useRef(0);
  const initialRefreshTickRef = useRef(refreshTick);
  const activeSearchIdRef = useRef<string | null>(null);
  const searchEpochRef = useRef(0);
  const searchUnsubRef = useRef<(() => void) | null>(null);

  const activeSearchJob = useMemo(
    () => (activeSearchId ? searchJobs.find((j) => j.id === activeSearchId) ?? null : null),
    [activeSearchId, searchJobs]
  );
  const isSearching = activeSearchJob?.status === 'running';

  const detachAndCancelActiveSearch = useCallback(
    (options?: { keepResults?: boolean }) => {
      searchEpochRef.current += 1;
      const currentId = activeSearchIdRef.current;
      if (searchUnsubRef.current) {
        searchUnsubRef.current();
        searchUnsubRef.current = null;
      }
      if (currentId) {
        onCancelSearch(currentId);
      }
      if (!options?.keepResults) {
        activeSearchIdRef.current = null;
        setActiveSearchId(null);
        setSearchResults(null);
      }
    },
    [onCancelSearch]
  );

  // Cancel any running search owned by this pane on unmount (e.g. closing split pane)
  useEffect(() => {
    return () => {
      if (searchUnsubRef.current) {
        searchUnsubRef.current();
        searchUnsubRef.current = null;
      }
      if (activeSearchIdRef.current) {
        onCancelSearch(activeSearchIdRef.current);
        activeSearchIdRef.current = null;
      }
    };
  }, [onCancelSearch]);

  const loadDirectory = async (options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    const seq = ++requestSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
      setSearchResults(null);
    }
    try {
      const res = await api.listDirectory(tab.sessionId, tab.path);
      if (seq !== requestSeqRef.current) return;
      setEntries(res.entries);
      setError(null);
      if (res.path && res.path !== tab.path) {
        onUpdateTab({ path: res.path });
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (!silent) {
        setError(err instanceof Error ? err.message : t('filePane.loadFailedFallback'));
        setEntries([]);
      }
    } finally {
      if (!silent && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  // Full navigation load when switching tab, session, or directory path:
  // immediately cancel any in-flight search so stale results can never hijack the new folder!
  useEffect(() => {
    detachAndCancelActiveSearch();
    void loadDirectory({ silent: false });
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [tab.id, tab.sessionId, tab.path]);

  // Silent in-place refresh when mutations/transfers complete (preserves scroll & avoids flicker)
  useEffect(() => {
    if (refreshTick === initialRefreshTickRef.current) return;
    void loadDirectory({ silent: true });
  }, [refreshTick]);

  // Real-time directory watcher SSE (fs.watch on local FS, smart signature watch on SFTP)
  useEffect(() => {
    if (!tab.sessionId || !tab.path) return;
    const url = `/api/fs/watch?sessionId=${encodeURIComponent(tab.sessionId)}&path=${encodeURIComponent(tab.path)}`;
    const es = new EventSource(url);
    es.addEventListener('change', () => {
      void loadDirectory({ silent: true });
    });
    return () => {
      es.close();
    };
  }, [tab.sessionId, tab.path]);

  // Auto-refresh when returning focus to the window (e.g. after editing in Finder/Dolphin/Terminal)
  useEffect(() => {
    let lastFocusRefresh = 0;
    const triggerFocusRefresh = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusRefresh < 800) return;
      lastFocusRefresh = now;
      void loadDirectory({ silent: true });
    };
    window.addEventListener('focus', triggerFocusRefresh);
    document.addEventListener('visibilitychange', triggerFocusRefresh);
    return () => {
      window.removeEventListener('focus', triggerFocusRefresh);
      document.removeEventListener('visibilitychange', triggerFocusRefresh);
    };
  }, [tab.sessionId, tab.path]);

  // Observe container height for virtualized list
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((items) => {
      for (const item of items) {
        setViewportHeight(item.contentRect.height);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const visibleEntries = useMemo(() => {
    const source: FileEntry[] = searchResults ?? entries;
    const filtered = source.filter((entry) => {
      if (!tab.showHidden && entry.hidden) return false;
      if (!searchResults && tab.searchQuery.trim()) {
        return entry.name.toLowerCase().includes(tab.searchQuery.trim().toLowerCase());
      }
      return true;
    });
    return sortEntries(filtered, tab.sortField, tab.sortDirection, true, t);
  }, [entries, searchResults, tab.showHidden, tab.searchQuery, tab.sortField, tab.sortDirection, t]);

  useEffect(() => {
    onEntriesChange?.(visibleEntries);
  }, [visibleEntries, onEntriesChange]);

  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const cutSet = useMemo(() => new Set(cutPaths), [cutPaths]);

  const selectedEntries = useMemo(
    () => visibleEntries.filter((e) => selectedSet.has(e.path)),
    [visibleEntries, selectedSet]
  );

  // Trigger inline rename from keyboard shortcut (F2 / Enter)
  useEffect(() => {
    if (renameSignal > 0 && isFocused && selectedEntries.length === 1) {
      startRename(selectedEntries[0]);
    }
  }, [renameSignal]);

  const startRename = (entry: FileEntry) => {
    setRenamingPath(entry.path);
    setRenameDraft(entry.name);
    setTimeout(() => {
      const inp = renameInputRef.current;
      if (!inp) return;
      inp.focus();
      const dotIdx = entry.kind === 'file' ? entry.name.lastIndexOf('.') : -1;
      if (dotIdx > 0) inp.setSelectionRange(0, dotIdx);
      else inp.select();
    }, 0);
  };

  const commitRename = async () => {
    if (!renamingPath) return;
    const oldPath = renamingPath;
    const nextName = renameDraft.trim();
    const original = visibleEntries.find((e) => e.path === oldPath);
    setRenamingPath(null);
    if (!nextName || !original || nextName === original.name) return;
    try {
      const token = await onRequestWriteAuth({
        operation: 'rename',
        sessionId: tab.sessionId,
        paths: [oldPath],
        targetName: nextName,
      });
      if (!token) return;
      const res = await api.rename(tab.sessionId, oldPath, nextName, token);
      onNotify(t('toast.renamed', { name: nextName }));
      await loadDirectory({ silent: true });
      onMutated?.();
      onSelectPaths([res.path]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('toast.renameFailed'), 'error');
    }
  };

  const runRecursiveSearch = async () => {
    const q = tab.searchQuery.trim();
    if (!q) {
      detachAndCancelActiveSearch();
      return;
    }

    // Cancel any previous search owned by this pane before starting a new one
    detachAndCancelActiveSearch();
    const myEpoch = ++searchEpochRef.current;
    setError(null);
    setSearchResults([]);

    try {
      const job = await api.startSearch({
        sessionId: tab.sessionId,
        path: tab.path,
        query: q,
        includeHidden: tab.showHidden,
      });

      // Guard: if user already navigated away or started another search while startSearch was in flight
      if (myEpoch !== searchEpochRef.current) {
        onCancelSearch(job.id);
        return;
      }

      activeSearchIdRef.current = job.id;
      setActiveSearchId(job.id);
      onSearchStarted(job);

      // Subscribe to live incremental SSE match batches for this job
      searchUnsubRef.current = registerSearchMatchListener(job.id, (batch) => {
        if (activeSearchIdRef.current !== job.id) return;
        setSearchResults((prev) => {
          const base = prev ?? [];
          if (batch.length === 0) return base;
          const seen = new Set(base.map((item) => item.path));
          const merged = [...base];
          for (const item of batch) {
            if (!seen.has(item.path)) {
              seen.add(item.path);
              merged.push(item);
            }
          }
          return merged;
        });
      });

      // Hydrate any matches already emitted before listener registration
      const initial = await api.getSearchResults(job.id).catch(() => null);
      if (initial && activeSearchIdRef.current === job.id) {
        setSearchResults((prev) => {
          const base = prev ?? [];
          const seen = new Set(base.map((item) => item.path));
          const merged = [...base];
          for (const item of initial.results) {
            if (!seen.has(item.path)) {
              seen.add(item.path);
              merged.push(item);
            }
          }
          return merged;
        });
      }
    } catch (err) {
      if (myEpoch === searchEpochRef.current) {
        setSearchResults(null);
        setActiveSearchId(null);
        activeSearchIdRef.current = null;
        onNotify(err instanceof Error ? err.message : t('toast.searchFailed'), 'error');
      }
    }
  };

  const handleCancelCurrentSearch = () => {
    if (!activeSearchIdRef.current) return;
    detachAndCancelActiveSearch({ keepResults: true });
    onNotify(t('toast.searchCancelled'));
  };

  const handleSortClick = (field: SortField) => {
    if (tab.sortField === field) {
      onUpdateTab({ sortDirection: tab.sortDirection === 'asc' ? 'desc' : 'asc' });
    } else {
      onUpdateTab({ sortField: field, sortDirection: field === 'mtime' || field === 'size' ? 'desc' : 'asc' });
    }
  };

  const handleItemClick = (entry: FileEntry, idx: number, e: React.MouseEvent) => {
    e.stopPropagation();
    onFocusPane();
    if (e.shiftKey && lastClickedIndexRef.current >= 0) {
      const start = Math.min(lastClickedIndexRef.current, idx);
      const end = Math.max(lastClickedIndexRef.current, idx);
      const rangePaths = visibleEntries.slice(start, end + 1).map((item) => item.path);
      if (e.metaKey || e.ctrlKey) {
        const merged = Array.from(new Set([...selectedPaths, ...rangePaths]));
        onSelectPaths(merged);
      } else {
        onSelectPaths(rangePaths);
      }
      return;
    }

    lastClickedIndexRef.current = idx;
    if (e.metaKey || e.ctrlKey) {
      if (selectedSet.has(entry.path)) {
        onSelectPaths(selectedPaths.filter((p) => p !== entry.path));
      } else {
        onSelectPaths([...selectedPaths, entry.path]);
      }
    } else {
      onSelectPaths([entry.path]);
    }
  };

  const handleItemDoubleClick = (entry: FileEntry) => {
    if (entry.kind === 'directory' || (entry.kind === 'symlink' && entry.symlinkIsDir)) {
      detachAndCancelActiveSearch();
      onUpdateTab({ searchQuery: '' });
      onNavigate(entry.path);
    } else {
      onOpenPreview(entry);
    }
  };

  const handleRowDragStart = (entry: FileEntry, e: React.DragEvent) => {
    const dragEntries = selectedSet.has(entry.path) ? selectedEntries : [entry];
    if (!selectedSet.has(entry.path)) {
      onSelectPaths([entry.path]);
    }

    const payload: InternalDragPayload = {
      type: 'portside-internal-drag',
      sourceSessionId: tab.sessionId,
      sourcePaths: dragEntries.map((item) => item.path),
    };
    e.dataTransfer.setData('application/x-portside-drag', JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', dragEntries.map((item) => item.path).join('\n'));
    e.dataTransfer.effectAllowed = 'copyMove';

    // Enable outbound drag-to-desktop / Finder / Dolphin via Chromium DownloadURL for single remote/local file
    if (dragEntries.length === 1 && dragEntries[0].kind === 'file') {
      const f = dragEntries[0];
      const downloadUrl = api.getDownloadFileUrl(tab.sessionId, f.path);
      e.dataTransfer.setData('DownloadURL', `${f.mimeType || 'application/octet-stream'}:${f.name}:${downloadUrl}`);
    }
  };

  const handleDropToTarget = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverCanvas(false);
    setDragOverFolderPath(null);
    onFocusPane();

    const internalRaw = e.dataTransfer.getData('application/x-portside-drag');
    if (internalRaw) {
      try {
        const payload = JSON.parse(internalRaw) as InternalDragPayload;
        if (payload.type === 'portside-internal-drag' && payload.sourcePaths.length > 0) {
          const copyMode = e.altKey || e.ctrlKey || payload.sourceSessionId !== tab.sessionId;
          onInternalDrop(payload, targetDir, copyMode);
          return;
        }
      } catch {
        // Ignore malformed internal payload
      }
    }

    // Inbound files/folders dropped from OS Finder or Dolphin
    const droppedFiles = await extractDroppedFiles(e.dataTransfer);
    if (droppedFiles.length > 0) {
      onUploadFiles(droppedFiles, targetDir);
    }
  };

  const handleContextMenu = (e: React.MouseEvent, entry: FileEntry | null) => {
    e.preventDefault();
    e.stopPropagation();
    onFocusPane();
    if (entry && !selectedSet.has(entry.path)) {
      onSelectPaths([entry.path]);
    }
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  };

  const buildContextMenuItems = (): ContextMenuItem[] => {
    const entry = contextMenu?.entry;
    if (!entry) {
      return [
        { id: 'new-folder', label: t('contextMenu.newFolder'), shortcut: '⇧⌘N', onClick: onNewFolder },
        { id: 'new-file', label: t('contextMenu.newFile'), onClick: onNewFile },
        {
          id: 'upload-files',
          label: t('contextMenu.uploadFiles'),
          dividerBefore: true,
          onClick: () => fileUploadRef.current?.click(),
        },
        {
          id: 'upload-dir',
          label: t('contextMenu.uploadDir'),
          onClick: () => folderUploadRef.current?.click(),
        },
        {
          id: 'paste',
          label: t('contextMenu.pasteHere'),
          shortcut: '⌘V',
          disabled: !hasClipboard,
          dividerBefore: true,
          onClick: onPaste,
        },
        {
          id: 'toggle-hidden',
          label: tab.showHidden ? t('contextMenu.hideDotfiles') : t('contextMenu.showDotfiles'),
          shortcut: '⇧⌘.',
          onClick: () => onUpdateTab({ showHidden: !tab.showHidden }),
        },
        { id: 'refresh', label: t('contextMenu.refreshDir'), shortcut: 'F5', onClick: () => void loadDirectory() },
      ];
    }

    const targets = selectedEntries.length > 0 ? selectedEntries : [entry];
    const single = targets.length === 1 ? targets[0] : null;
    const isDir = single && (single.kind === 'directory' || (single.kind === 'symlink' && single.symlinkIsDir));

    const items: ContextMenuItem[] = [];
    if (single) {
      items.push({
        id: 'open',
        label: isDir ? t('contextMenu.openDir') : t('contextMenu.openDefault'),
        shortcut: isDir ? '↵' : 'Space',
        onClick: () => (isDir ? onNavigate(single.path) : onOpenPreview(single)),
      });
      if (!isDir) {
        items.push({
          id: 'open-with',
          label: t('contextMenu.openWith'),
          submenu: [
            ...getOpenModeOptions(t).map((opt) => ({
              id: `open-with-${opt.id}`,
              label: opt.label,
              onClick: () => onOpenPreview(single, opt.id),
            })),
            {
              id: 'open-with-settings',
              label: t('contextMenu.configureDefaultOpen'),
              dividerBefore: true,
              onClick: onOpenSettings,
            },
          ],
        });
      }
    }
    items.push({
      id: 'download',
      label: targets.length > 1 || isDir ? t('contextMenu.downloadZip') : t('contextMenu.downloadFile'),
      onClick: () => onDownloadEntries(targets),
    });
    items.push({
      id: 'copy',
      label: t('contextMenu.copy'),
      shortcut: '⌘C',
      dividerBefore: true,
      onClick: () => onCopy(targets),
    });
    items.push({
      id: 'cut',
      label: t('contextMenu.cut'),
      shortcut: '⌘X',
      onClick: () => onCut(targets),
    });
    items.push({
      id: 'paste',
      label: t('contextMenu.pasteHere'),
      shortcut: '⌘V',
      disabled: !hasClipboard,
      onClick: onPaste,
    });
    if (single) {
      items.push({
        id: 'rename',
        label: t('contextMenu.rename'),
        shortcut: 'F2',
        dividerBefore: true,
        onClick: () => startRename(single),
      });
      items.push({
        id: 'copy-path',
        label: t('contextMenu.copyFullPath'),
        onClick: () => {
          navigator.clipboard?.writeText(single.path).catch(() => {});
          onNotify(t('toast.copiedPath', { path: single.path }));
        },
      });
    }
    items.push({
      id: 'chmod',
      label: t('contextMenu.chmod'),
      dividerBefore: !single,
      onClick: () => onOpenChmod(targets),
    });
    if (single) {
      items.push({
        id: 'props',
        label: t('contextMenu.properties'),
        shortcut: '⌘I',
        onClick: () => onOpenProperties(single),
      });
    }
    items.push({
      id: 'delete',
      label: targets.length > 1 ? t('contextMenu.deleteSelected', { count: targets.length }) : t('contextMenu.delete'),
      shortcut: 'Del',
      danger: true,
      dividerBefore: true,
      onClick: () => onDelete(targets),
    });

    return items;
  };

  // Virtualization slice for List mode
  const totalRows = visibleEntries.length;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const topSpacer = startRow * ROW_HEIGHT;
  const bottomSpacer = Math.max(0, (totalRows - endRow) * ROW_HEIGHT);

  const renderSortIcon = (field: SortField) => {
    if (tab.sortField !== field) return null;
    return tab.sortDirection === 'asc' ? <ArrowUp size={11.5} /> : <ArrowDown size={11.5} />;
  };

  const totalSize = useMemo(
    () => visibleEntries.reduce((acc, item) => acc + (item.kind === 'file' ? item.size : 0), 0),
    [visibleEntries]
  );

  return (
    <div
      onMouseDown={onFocusPane}
      className={`flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-[#161920] relative overflow-hidden ${
        isFocused ? '' : 'opacity-95'
      }`}
    >
      {/* Hidden native upload inputs */}
      <input
        ref={fileUploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []).map((file) => ({
            file,
            relativePath: file.name,
          }));
          if (list.length > 0) onUploadFiles(list, tab.path);
          e.target.value = '';
        }}
      />
      <input
        ref={folderUploadRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []).map((file) => ({
            file,
            relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
          }));
          if (list.length > 0) onUploadFiles(list, tab.path);
          e.target.value = '';
        }}
      />

      <PaneToolbar
        paneId={paneId}
        session={session}
        currentPath={tab.path}
        canGoBack={tab.historyIndex > 0}
        canGoForward={tab.historyIndex < tab.history.length - 1}
        loading={loading}
        viewMode={tab.viewMode}
        showHidden={tab.showHidden}
        searchQuery={tab.searchQuery}
        isRecursiveSearch={searchResults !== null}
        isSearching={isSearching}
        focusPathSignal={focusPathSignal}
        focusSearchSignal={focusSearchSignal}
        onGoBack={() => {
          detachAndCancelActiveSearch();
          onGoBack();
        }}
        onGoForward={() => {
          detachAndCancelActiveSearch();
          onGoForward();
        }}
        onGoUp={() => {
          detachAndCancelActiveSearch();
          onGoUp();
        }}
        onRefresh={() => {
          detachAndCancelActiveSearch();
          void loadDirectory();
        }}
        onNavigate={(p) => {
          detachAndCancelActiveSearch();
          onNavigate(p);
        }}
        onChangeViewMode={(viewMode) => onUpdateTab({ viewMode })}
        onToggleHidden={() => onUpdateTab({ showHidden: !tab.showHidden })}
        onChangeSearch={(q) => {
          onUpdateTab({ searchQuery: q });
          if (!q.trim()) detachAndCancelActiveSearch();
        }}
        onRunRecursiveSearch={() => void runRecursiveSearch()}
        onCancelSearch={handleCancelCurrentSearch}
        onClearSearch={() => {
          onUpdateTab({ searchQuery: '' });
          detachAndCancelActiveSearch();
        }}
        onNewFolder={onNewFolder}
        onNewFile={onNewFile}
        onUploadFilesClick={() => fileUploadRef.current?.click()}
        onUploadFolderClick={() => folderUploadRef.current?.click()}
      />

      {/* Search Mode / Live Progress Banner */}
      {searchResults !== null && (
        <div
          className={`px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 ${
            isSearching
              ? 'bg-blue-50/90 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900/60 text-blue-900 dark:text-blue-100'
              : activeSearchJob?.status === 'cancelled'
                ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-900/50 text-amber-900 dark:text-amber-200'
                : 'bg-blue-50/80 dark:bg-blue-950/30 border-blue-200/70 dark:border-blue-900/50 text-blue-800 dark:text-blue-200'
          }`}
        >
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              {isSearching && <Loader2 size={13} className="animate-spin text-blue-600 dark:text-blue-400 shrink-0" />}
              <span className="font-medium truncate">
                {isSearching && activeSearchJob
                  ? t('filePane.searchBannerRunning', {
                      query: activeSearchJob.query,
                      dirs: activeSearchJob.dirsScanned,
                      files: activeSearchJob.filesScanned,
                      count: searchResults.length,
                    })
                  : activeSearchJob?.status === 'cancelled'
                    ? t('filePane.searchBannerCancelled', {
                        query: activeSearchJob.query,
                        count: searchResults.length,
                      })
                    : activeSearchJob?.truncated
                      ? t('filePane.searchBannerTruncated', {
                          query: activeSearchJob.query,
                          count: searchResults.length,
                        })
                      : t('filePane.searchBanner', {
                          query: activeSearchJob?.query || tab.searchQuery,
                          count: searchResults.length,
                        })}
              </span>
            </div>
            {isSearching && activeSearchJob?.currentDir && (
              <div className="text-[11px] font-mono text-blue-700/80 dark:text-blue-300/80 truncate">
                {t('filePane.searchScanningPath', { path: activeSearchJob.currentDir })}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isSearching && (
              <button
                type="button"
                onClick={handleCancelCurrentSearch}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-600 text-white hover:bg-red-700 font-medium cursor-pointer"
              >
                <X size={12} />
                {t('filePane.cancelSearchBtn')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                detachAndCancelActiveSearch();
                onUpdateTab({ searchQuery: '' });
              }}
              className="text-blue-700 dark:text-blue-300 hover:underline cursor-pointer"
            >
              {t('filePane.backToDirectory')}
            </button>
          </div>
        </div>
      )}

      {/* List Column Headers */}
      {tab.viewMode === 'list' && (
        <div className="h-8 px-3 border-b border-slate-200 dark:border-slate-800 bg-[#FAFBFD] dark:bg-[#14171E] grid grid-cols-[minmax(200px,1fr)_96px_142px_102px_104px] items-center text-[11.5px] font-medium text-slate-500 dark:text-slate-400 select-none shrink-0">
          <button
            type="button"
            onClick={() => handleSortClick('name')}
            className="flex items-center gap-1 text-left hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            {t('filePane.colName')} {renderSortIcon('name')}
          </button>
          <button
            type="button"
            onClick={() => handleSortClick('size')}
            className="flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer pr-2"
          >
            {t('filePane.colSize')} {renderSortIcon('size')}
          </button>
          <button
            type="button"
            onClick={() => handleSortClick('mtime')}
            className="flex items-center gap-1 text-left hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer pl-2"
          >
            {t('filePane.colModified')} {renderSortIcon('mtime')}
          </button>
          <button
            type="button"
            onClick={() => handleSortClick('permissions')}
            className="flex items-center gap-1 text-left hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            {t('filePane.colPermissions')} {renderSortIcon('permissions')}
          </button>
          <button
            type="button"
            onClick={() => handleSortClick('kind')}
            className="flex items-center gap-1 text-left hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            {t('filePane.colKind')} {renderSortIcon('kind')}
          </button>
        </div>
      )}

      {/* Main File Canvas with Drag & Drop */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onClick={() => {
          onFocusPane();
          onSelectPaths([]);
        }}
        onContextMenu={(e) => handleContextMenu(e, null)}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverCanvas(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) {
            setDragOverCanvas(false);
            setDragOverFolderPath(null);
          }
        }}
        onDrop={(e) => void handleDropToTarget(e, tab.path)}
        className={`flex-1 overflow-y-auto overflow-x-hidden relative select-none ${
          dragOverCanvas && !dragOverFolderPath
            ? 'ring-2 ring-inset ring-blue-500/80 bg-blue-50/40 dark:bg-blue-950/20'
            : ''
        }`}
      >
        {loading && entries.length === 0 ? (
          <div className="p-3 space-y-1.5">
            {Array.from({ length: 10 }).map((_, i) => (
              <div
                key={i}
                className="h-8 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse"
              />
            ))}
          </div>
        ) : error ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center">
            <AlertCircle size={32} className="text-red-500 mb-3" />
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mb-1">
              {t('filePane.loadFailedTitle')}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 max-w-md mb-4">
              {error}
            </div>
            <button
              type="button"
              onClick={() => void loadDirectory()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
            >
              <RefreshCw size={13} />
              {t('common.retry')}
            </button>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center">
            {isSearching ? (
              <>
                <Loader2 size={30} className="text-blue-500 animate-spin mb-3" />
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('filePane.searchingPlaceholder', { query: activeSearchJob?.query || tab.searchQuery })}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 max-w-md mb-4">
                  {t('filePane.searchingPlaceholderHint')}
                </div>
                <button
                  type="button"
                  onClick={handleCancelCurrentSearch}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                >
                  <X size={13} />
                  {t('filePane.cancelSearchBtn')}
                </button>
              </>
            ) : (
              <>
                <FolderOpen size={36} className="text-slate-300 dark:text-slate-700 mb-3" />
                <div className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tab.searchQuery.trim() ? t('filePane.noSearchMatches') : t('filePane.emptyFolder')}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                  {tab.searchQuery.trim() ? t('filePane.noSearchMatchesHint') : t('filePane.emptyFolderHint')}
                </div>
              </>
            )}
            {!isSearching && !tab.searchQuery.trim() && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewFolder();
                  }}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('filePane.newFolderBtn')}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    fileUploadRef.current?.click();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  <Upload size={13} />
                  {t('filePane.uploadFilesBtn')}
                </button>
              </div>
            )}
          </div>
        ) : tab.viewMode === 'list' ? (
          <div>
            {topSpacer > 0 && <div style={{ height: topSpacer }} />}
            {visibleEntries.slice(startRow, endRow).map((entry, offsetIdx) => {
              const idx = startRow + offsetIdx;
              const isSelected = selectedSet.has(entry.path);
              const isCut = cutSet.has(entry.path);
              const isRenaming = renamingPath === entry.path;
              const isFolderDropTarget = dragOverFolderPath === entry.path;
              const isDir = entry.kind === 'directory' || (entry.kind === 'symlink' && entry.symlinkIsDir);
              const relPath = (entry as SearchResultEntry).relativePath;

              return (
                <div
                  key={entry.path}
                  draggable={!isRenaming}
                  onDragStart={(e) => handleRowDragStart(entry, e)}
                  onDragOver={(e) => {
                    if (isDir) {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverFolderPath(entry.path);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverFolderPath === entry.path) setDragOverFolderPath(null);
                  }}
                  onDrop={(e) => {
                    if (isDir) void handleDropToTarget(e, entry.path);
                  }}
                  onClick={(e) => handleItemClick(entry, idx, e)}
                  onDoubleClick={() => !isRenaming && handleItemDoubleClick(entry)}
                  onContextMenu={(e) => handleContextMenu(e, entry)}
                  style={{ height: ROW_HEIGHT }}
                  className={`px-3 grid grid-cols-[minmax(200px,1fr)_96px_142px_102px_104px] items-center text-[13px] border-b border-slate-100 dark:border-slate-800/50 transition-colors cursor-default ${
                    isFolderDropTarget
                      ? 'bg-blue-100 dark:bg-blue-900/50 ring-1 ring-inset ring-blue-500'
                      : isSelected
                        ? isFocused
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-700/70 text-slate-900 dark:text-slate-100'
                        : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/55'
                  } ${isCut ? 'opacity-50' : ''}`}
                >
                  {/* Name cell */}
                  <div className="flex items-center gap-2.5 min-w-0 pr-2">
                    <FileIcon
                      entry={entry}
                      size={17}
                      className={isSelected && isFocused ? '!text-white !fill-white/20' : ''}
                    />
                    {isRenaming ? (
                      <input
                        ref={renameInputRef}
                        value={renameDraft}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => void commitRename()}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') void commitRename();
                          if (e.key === 'Escape') setRenamingPath(null);
                        }}
                        className="flex-1 min-w-0 px-1.5 py-0.5 text-[13px] rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-blue-500 outline-none"
                      />
                    ) : (
                      <div className="min-w-0 flex-1 flex items-baseline gap-2">
                        <span className="truncate font-medium">{entry.name}</span>
                        {relPath && relPath !== entry.name && (
                          <span
                            className={`truncate text-[11px] font-mono ${
                              isSelected && isFocused ? 'text-blue-100' : 'text-slate-400'
                            }`}
                          >
                            {relPath}
                          </span>
                        )}
                        {entry.symlinkTarget && (
                          <span
                            className={`truncate text-[11px] font-mono ${
                              isSelected && isFocused ? 'text-blue-100' : 'text-slate-400'
                            }`}
                          >
                            → {entry.symlinkTarget}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Size */}
                  <div
                    className={`text-right pr-2 text-[12px] font-mono tabular-nums ${
                      isSelected && isFocused ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {entry.kind === 'directory' ? '—' : formatBytes(entry.size)}
                  </div>

                  {/* Modified Date */}
                  <div
                    className={`pl-2 text-[12px] font-mono tabular-nums whitespace-nowrap ${
                      isSelected && isFocused ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {formatDateTime(entry.mtime)}
                  </div>

                  {/* Permissions */}
                  <div
                    className={`text-[11.5px] font-mono tabular-nums whitespace-nowrap ${
                      isSelected && isFocused ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                    title={t('filePane.octalTooltip', { octal: entry.octal })}
                  >
                    {entry.permissions}
                  </div>

                  {/* Kind */}
                  <div
                    className={`text-[12px] truncate ${
                      isSelected && isFocused ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {describeFileKind(entry, t)}
                  </div>
                </div>
              );
            })}
            {bottomSpacer > 0 && <div style={{ height: bottomSpacer }} />}
          </div>
        ) : (
          /* Icon Grid View (Finder style) */
          <div className="p-3 grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
            {visibleEntries.map((entry, idx) => {
              const isSelected = selectedSet.has(entry.path);
              const isCut = cutSet.has(entry.path);
              const isRenaming = renamingPath === entry.path;
              const isDir = entry.kind === 'directory' || (entry.kind === 'symlink' && entry.symlinkIsDir);

              return (
                <div
                  key={entry.path}
                  draggable={!isRenaming}
                  onDragStart={(e) => handleRowDragStart(entry, e)}
                  onDragOver={(e) => {
                    if (isDir) {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverFolderPath(entry.path);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverFolderPath === entry.path) setDragOverFolderPath(null);
                  }}
                  onDrop={(e) => {
                    if (isDir) void handleDropToTarget(e, entry.path);
                  }}
                  onClick={(e) => handleItemClick(entry, idx, e)}
                  onDoubleClick={() => !isRenaming && handleItemDoubleClick(entry)}
                  onContextMenu={(e) => handleContextMenu(e, entry)}
                  className={`flex flex-col items-center p-2.5 rounded-lg text-center transition-colors cursor-default ${
                    dragOverFolderPath === entry.path
                      ? 'bg-blue-100 dark:bg-blue-900/50 ring-1 ring-blue-500'
                      : isSelected
                        ? isFocused
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-700/70 text-slate-900 dark:text-slate-100'
                        : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                  } ${isCut ? 'opacity-50' : ''}`}
                >
                  <FileIcon
                    entry={entry}
                    size={36}
                    className={`mb-2 ${isSelected && isFocused ? '!text-white !fill-white/20' : ''}`}
                  />
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void commitRename()}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') void commitRename();
                        if (e.key === 'Escape') setRenamingPath(null);
                      }}
                      className="w-full px-1 py-0.5 text-xs text-center rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-blue-500 outline-none"
                    />
                  ) : (
                    <span className="text-[12px] leading-snug line-clamp-2 break-all">
                      {entry.name}
                    </span>
                  )}
                  <span
                    className={`text-[10.5px] font-mono tabular-nums mt-0.5 ${
                      isSelected && isFocused ? 'text-blue-100' : 'text-slate-400'
                    }`}
                  >
                    {entry.kind === 'directory' ? t('filePane.folderShort') : formatBytes(entry.size)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Quiet Bottom Summary Bar (Finder/Dolphin style) */}
      <div className="h-7 px-3 border-t border-slate-200 dark:border-slate-800/90 bg-[#F8F9FB] dark:bg-[#14171E] flex items-center justify-between text-[11.5px] text-slate-500 dark:text-slate-400 shrink-0 select-none">
        <div className="flex items-center gap-2 truncate tabular-nums">
          <span>{t('filePane.statusItems', { count: visibleEntries.length })}</span>
          <span aria-hidden="true">·</span>
          <span>{formatBytes(totalSize)}</span>
          {selectedEntries.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-slate-700 dark:text-slate-200 font-medium">
                {t('filePane.statusSelected', { count: selectedEntries.length })}
                {selectedEntries.every((e) => e.kind === 'file')
                  ? ` (${formatBytes(selectedEntries.reduce((a, b) => a + b.size, 0))})`
                  : ''}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] truncate">
          <span>{session?.type === 'sftp' ? `${session.username}@${session.host}` : t('app.localFs')}</span>
        </div>
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={buildContextMenuItems()}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
