import { formatShortcutDisplay } from '../../utils/shortcuts';
import type { ShortcutActionId } from '../../shared/types';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Eye,
  EyeOff,
  FilePlus2,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { DirectorySuggestion, SessionInfo } from '../../shared/types';
import { splitBreadcrumbs } from '../../utils/format';

interface PaneToolbarProps {
  shortcuts: Record<ShortcutActionId, string>;
  paneId: string;
  sessionId: string;
  session: SessionInfo | undefined;
  currentPath: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  viewMode: 'list' | 'grid';
  showHidden: boolean;
  searchQuery: string;
  isRecursiveSearch: boolean;
  isSearching: boolean;
  focusPathSignal: number;
  focusSearchSignal: number;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoUp: () => void;
  onRefresh: () => void;
  onNavigate: (path: string) => void;
  onChangeViewMode: (mode: 'list' | 'grid') => void;
  onToggleHidden: () => void;
  onChangeSearch: (q: string) => void;
  onRunRecursiveSearch: () => void;
  onCancelSearch: () => void;
  onClearSearch: () => void;
  onNewFolder: () => void;
  onNewFile: () => void;
  onOpenInTerminal: () => void;
  onUploadFilesClick: () => void;
  onUploadFolderClick: () => void;
}

function splitPathForCompletion(raw: string): { parentDir: string; prefix: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '~') return { parentDir: '~', prefix: '' };
  if (trimmed.startsWith('~/')) {
    const rest = trimmed.slice(2);
    const slash = rest.lastIndexOf('/');
    if (slash < 0) return { parentDir: '~', prefix: rest };
    return { parentDir: `~/${rest.slice(0, slash)}`, prefix: rest.slice(slash + 1) };
  }
  const normalized = trimmed.replace(/\\/g, '/');
  if (normalized === '/') return { parentDir: '/', prefix: '' };
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) return null;
  const parentDir = lastSlash === 0 ? '/' : normalized.slice(0, lastSlash);
  const prefix = normalized.slice(lastSlash + 1);
  return { parentDir, prefix };
}

export function PaneToolbar({
  shortcuts,
  sessionId,
  session,
  currentPath,
  canGoBack,
  canGoForward,
  loading,
  viewMode,
  showHidden,
  searchQuery,
  isRecursiveSearch,
  isSearching,
  focusPathSignal,
  focusSearchSignal,
  onGoBack,
  onGoForward,
  onGoUp,
  onRefresh,
  onNavigate,
  onChangeViewMode,
  onToggleHidden,
  onChangeSearch,
  onRunRecursiveSearch,
  onCancelSearch,
  onClearSearch,
  onNewFolder,
  onNewFile,
  onOpenInTerminal,
  onUploadFilesClick,
  onUploadFolderClick,
}: PaneToolbarProps) {
  const { t } = useI18n();
  const hint = (label: string, action: ShortcutActionId) =>
    `${label} (${formatShortcutDisplay(shortcuts[action])})`;
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(currentPath);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);

  // Manual path bar autocomplete state
  const [suggestions, setSuggestions] = useState<DirectorySuggestion[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
  const suggestSeqRef = useRef(0);

  // Clickable breadcrumb chevron dropdown state
  const [crumbDropdown, setCrumbDropdown] = useState<{
    parentPath: string;
    left: number;
    top: number;
    loading: boolean;
    items: DirectorySuggestion[];
    error?: string;
  } | null>(null);
  const crumbDropdownRef = useRef<HTMLDivElement>(null);
  const crumbSeqRef = useRef(0);

  const pathBarRef = useRef<HTMLDivElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const uploadMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPathDraft(currentPath);
  }, [currentPath]);

  useEffect(() => {
    if (focusPathSignal > 0) {
      setCrumbDropdown(null);
      setEditingPath(true);
      setPathDraft(currentPath);
      setTimeout(() => {
        pathInputRef.current?.focus();
        pathInputRef.current?.select();
      }, 0);
    }
  }, [focusPathSignal, currentPath]);

  useEffect(() => {
    if (focusSearchSignal > 0) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [focusSearchSignal]);

  // Dismiss upload dropdown on outside click
  useEffect(() => {
    if (!uploadMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (uploadMenuRef.current && !uploadMenuRef.current.contains(e.target as Node)) {
        setUploadMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [uploadMenuOpen]);

  // Dismiss breadcrumb chevron dropdown on outside click / Escape
  useEffect(() => {
    if (!crumbDropdown) return;
    const onOutside = (e: MouseEvent) => {
      if (crumbDropdownRef.current && !crumbDropdownRef.current.contains(e.target as Node)) {
        setCrumbDropdown(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCrumbDropdown(null);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [crumbDropdown]);

  // Debounced manual path autocomplete
  useEffect(() => {
    if (!editingPath) {
      setSuggestions([]);
      setActiveSuggestionIdx(-1);
      setLoadingSuggestions(false);
      return;
    }
    const parsed = splitPathForCompletion(pathDraft);
    if (!parsed) {
      setSuggestions([]);
      setActiveSuggestionIdx(-1);
      return;
    }

    const seq = ++suggestSeqRef.current;
    const timer = window.setTimeout(() => {
      setLoadingSuggestions(true);
      api
        .listSubdirectories(sessionId, parsed.parentDir, parsed.prefix, 30)
        .then((res) => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions(res.directories);
          setActiveSuggestionIdx(res.directories.length > 0 ? 0 : -1);
        })
        .catch(() => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions([]);
          setActiveSuggestionIdx(-1);
        })
        .finally(() => {
          if (seq === suggestSeqRef.current) setLoadingSuggestions(false);
        });
    }, 110);

    return () => window.clearTimeout(timer);
  }, [editingPath, pathDraft, sessionId]);

  const openCrumbChevronDropdown = useCallback(
    (parentPath: string, buttonEl: HTMLButtonElement) => {
      if (crumbDropdown && crumbDropdown.parentPath === parentPath) {
        setCrumbDropdown(null);
        return;
      }
      const rect = buttonEl.getBoundingClientRect();
      const left = Math.min(rect.left, Math.max(8, window.innerWidth - 250));
      const top = rect.bottom + 4;
      const seq = ++crumbSeqRef.current;

      setCrumbDropdown({
        parentPath,
        left,
        top,
        loading: true,
        items: [],
      });

      api
        .listSubdirectories(sessionId, parentPath, '', 80)
        .then((res) => {
          if (seq !== crumbSeqRef.current) return;
          setCrumbDropdown((prev) =>
            prev && prev.parentPath === parentPath
              ? { ...prev, loading: false, items: res.directories }
              : prev
          );
        })
        .catch((err) => {
          if (seq !== crumbSeqRef.current) return;
          setCrumbDropdown((prev) =>
            prev && prev.parentPath === parentPath
              ? {
                  ...prev,
                  loading: false,
                  items: [],
                  error: err instanceof Error ? err.message : t('toolbar.loadSubdirsFailed'),
                }
              : prev
          );
        });
    },
    [crumbDropdown, sessionId, t]
  );

  const commitManualPath = (target?: string) => {
    const chosen = (target ?? pathDraft).trim();
    setEditingPath(false);
    setSuggestions([]);
    setActiveSuggestionIdx(-1);
    if (chosen && chosen !== currentPath) {
      onNavigate(chosen);
    } else {
      setPathDraft(currentPath);
    }
  };

  const crumbs = splitBreadcrumbs(currentPath);

  return (
    <div className="relative px-2.5 py-2 bg-[#F8F9FB] dark:bg-[#151820] border-b border-slate-200 dark:border-slate-800/90 flex flex-wrap items-center gap-2 shrink-0 select-none">
      {/* Navigation Arrows */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          disabled={!canGoBack}
          onClick={onGoBack}
          title={hint(t('toolbar.back'), 'goBack')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          disabled={!canGoForward}
          onClick={onGoForward}
          title={hint(t('toolbar.forward'), 'goForward')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          disabled={currentPath === '/'}
          onClick={onGoUp}
          title={hint(t('toolbar.up'), 'goUp')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          title={hint(t('toolbar.refresh'), 'refresh')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw size={13.5} className={loading ? 'animate-spin text-blue-600 dark:text-blue-400' : ''} />
        </button>
      </div>

      {/* Breadcrumb / Editable Path Bar with Autocomplete */}
      <div
        ref={pathBarRef}
        className="relative flex-1 min-w-[200px] h-7 rounded-md bg-white dark:bg-[#1B1F28] border border-slate-200 dark:border-slate-700/80 flex items-center px-2 focus-within:border-blue-500"
      >
        {editingPath ? (
          <>
            <form
              className="flex-1 flex items-center min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                if (activeSuggestionIdx >= 0 && suggestions[activeSuggestionIdx]) {
                  const s = suggestions[activeSuggestionIdx];
                  // If user already typed exact path or selected a candidate, navigate directly
                  commitManualPath(s.path);
                } else {
                  commitManualPath();
                }
              }}
            >
              <input
                ref={pathInputRef}
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onBlur={() => {
                  setEditingPath(false);
                  setSuggestions([]);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setPathDraft(currentPath);
                    setEditingPath(false);
                    setSuggestions([]);
                  } else if (e.key === 'ArrowDown') {
                    if (suggestions.length > 0) {
                      e.preventDefault();
                      setActiveSuggestionIdx((i) => (i + 1) % suggestions.length);
                    }
                  } else if (e.key === 'ArrowUp') {
                    if (suggestions.length > 0) {
                      e.preventDefault();
                      setActiveSuggestionIdx((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
                    }
                  } else if (e.key === 'Tab') {
                    if (suggestions.length > 0) {
                      e.preventDefault();
                      const chosen = suggestions[Math.max(0, activeSuggestionIdx)];
                      if (chosen) {
                        const next = chosen.path.endsWith('/') ? chosen.path : `${chosen.path}/`;
                        setPathDraft(next);
                      }
                    }
                  }
                }}
                className="w-full text-[12.5px] font-mono bg-transparent text-slate-900 dark:text-slate-100 outline-none"
                placeholder={t('toolbar.pathPlaceholder')}
              />
              {loadingSuggestions && (
                <Loader2 size={12} className="animate-spin text-slate-400 shrink-0 ml-1" />
              )}
            </form>

            {/* Path Autocomplete Candidates Dropdown */}
            {suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 max-h-64 overflow-y-auto rounded-lg bg-white dark:bg-[#1B1F28] border border-slate-200 dark:border-slate-700 shadow-xl py-1 z-50">
                <div className="px-2.5 py-1 text-[10.5px] text-slate-400 dark:text-slate-500 flex items-center justify-between border-b border-slate-100 dark:border-slate-800">
                  <span>{t('toolbar.pathSuggestionsTitle')}</span>
                  <span className="font-mono">Tab · Enter</span>
                </div>
                {suggestions.map((item, idx) => {
                  const active = idx === activeSuggestionIdx;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        commitManualPath(item.path);
                      }}
                      onMouseEnter={() => setActiveSuggestionIdx(idx)}
                      className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 transition-colors cursor-pointer ${
                        active
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Folder
                        size={13.5}
                        className={active ? 'text-white shrink-0' : 'text-blue-500 fill-blue-500/15 shrink-0'}
                      />
                      <span className="font-medium truncate">{item.name}</span>
                      <span
                        className={`ml-auto text-[10.5px] font-mono truncate max-w-[55%] ${
                          active ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {item.path}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div
            onClick={() => {
              setCrumbDropdown(null);
              setEditingPath(true);
              setTimeout(() => {
                pathInputRef.current?.focus();
                pathInputRef.current?.select();
              }, 0);
            }}
            title={hint(t('toolbar.editPathTooltip'), 'focusPath')}
            className="flex-1 flex items-center gap-0.5 overflow-x-auto text-[12.5px] cursor-text min-w-0"
          >
            <span className="text-[11.5px] text-slate-400 dark:text-slate-500 mr-1.5 whitespace-nowrap shrink-0">
              {session?.type === 'sftp' ? session.label : t('app.localShort')}
            </span>
            {crumbs.map((c, idx) => {
              const prevCrumb = idx > 0 ? crumbs[idx - 1] : null;
              const isChevronOpen = prevCrumb && crumbDropdown?.parentPath === prevCrumb.path;
              return (
                <div key={c.path} className="flex items-center shrink-0">
                  {prevCrumb && (
                    <button
                      type="button"
                      title={t('toolbar.browseSubdirsTooltip')}
                      onClick={(e) => {
                        e.stopPropagation();
                        openCrumbChevronDropdown(prevCrumb.path, e.currentTarget);
                      }}
                      className={`h-5 w-4 inline-flex items-center justify-center rounded transition-colors cursor-pointer shrink-0 ${
                        isChevronOpen
                          ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-300'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <ChevronRight
                        size={12}
                        className={`transition-transform duration-150 ${isChevronOpen ? 'rotate-90' : ''}`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCrumbDropdown(null);
                      onNavigate(c.path);
                    }}
                    className={`px-1 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer ${
                      idx === crumbs.length - 1
                        ? 'font-medium text-slate-900 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {c.label}
                  </button>
                </div>
              );
            })}
            {/* Trailing chevron to pick a child folder of the current directory */}
            {crumbs.length > 0 && (
              <button
                type="button"
                title={t('toolbar.browseSubdirsTooltip')}
                onClick={(e) => {
                  e.stopPropagation();
                  openCrumbChevronDropdown(crumbs[crumbs.length - 1].path, e.currentTarget);
                }}
                className={`h-5 w-4 inline-flex items-center justify-center rounded transition-colors cursor-pointer shrink-0 ${
                  crumbDropdown?.parentPath === crumbs[crumbs.length - 1].path
                    ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-300'
                    : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <ChevronRight
                  size={12}
                  className={`transition-transform duration-150 ${
                    crumbDropdown?.parentPath === crumbs[crumbs.length - 1].path ? 'rotate-90' : ''
                  }`}
                />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Breadcrumb Chevron Subdirectories Dropdown */}
      {crumbDropdown && (
        <div
          ref={crumbDropdownRef}
          style={{ left: crumbDropdown.left, top: crumbDropdown.top }}
          className="fixed w-60 max-h-72 overflow-y-auto rounded-lg bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-slate-700 shadow-xl py-1 z-50"
        >
          {crumbDropdown.loading ? (
            <div className="px-3 py-3 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 size={13} className="animate-spin text-blue-500" />
              <span>{t('common.loading')}</span>
            </div>
          ) : crumbDropdown.error ? (
            <div className="px-3 py-2.5 text-xs text-red-500">{crumbDropdown.error}</div>
          ) : crumbDropdown.items.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-400 text-center">
              {t('toolbar.noSubdirs')}
            </div>
          ) : (
            crumbDropdown.items.map((dir) => {
              const isCurrentBranch =
                currentPath === dir.path || currentPath.startsWith(`${dir.path}/`);
              return (
                <button
                  key={dir.path}
                  type="button"
                  onClick={() => {
                    setCrumbDropdown(null);
                    onNavigate(dir.path);
                  }}
                  className={`w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 transition-colors cursor-pointer ${
                    isCurrentBranch
                      ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-medium'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-blue-600 hover:text-white'
                  }`}
                >
                  <Folder size={13.5} className="shrink-0 opacity-80" />
                  <span className="truncate">{dir.name}</span>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Live Filter + Recursive Search */}
      <div className="relative flex items-center w-[176px] lg:w-[205px] h-7 rounded-md bg-white dark:bg-[#1B1F28] border border-slate-200 dark:border-slate-700/80 px-2 shrink-0">
        <Search size={13} className="text-slate-400 shrink-0 mr-1.5" />
        <input
          ref={searchInputRef}
          value={searchQuery}
          onChange={(e) => onChangeSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && searchQuery.trim()) {
              onRunRecursiveSearch();
            } else if (e.key === 'Escape') {
              if (isSearching) onCancelSearch();
              else onClearSearch();
            }
          }}
          title="type:file ext:log,txt size>1mb after:2025-01-01"
          placeholder={t('toolbar.searchPlaceholder')}
          className="w-full text-[12px] bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={onClearSearch}
            title={t('toolbar.clearSearch')}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer ml-1"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {isSearching ? (
        <button
          type="button"
          onClick={onCancelSearch}
          title={t('toolbar.cancelSearchTooltip')}
          className="h-7 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Loader2 size={12} className="animate-spin" />
          {t('toolbar.cancelSearch')}
        </button>
      ) : (
        searchQuery.trim() && (
          <button
            type="button"
            onClick={onRunRecursiveSearch}
            title={t('toolbar.recursiveSearchTooltip')}
            className={`h-7 px-2 text-xs rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isRecursiveSearch
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white dark:bg-[#1B1F28] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t('toolbar.recursiveSearch')}
          </button>
        )
      )}

      {/* Action Buttons */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onNewFolder}
          title={hint(t('toolbar.newFolder'), 'newFolder')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 cursor-pointer"
        >
          <FolderPlus size={14.5} />
        </button>
        <button
          type="button"
          onClick={onNewFile}
          title={t('toolbar.newFile')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 cursor-pointer"
        >
          <FilePlus2 size={14.5} />
        </button>
        <button
          type="button"
          onClick={onOpenInTerminal}
          title={hint(t('toolbar.openInTerminal'), 'openInTerminal')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 cursor-pointer"
        >
          <Terminal size={14} />
        </button>

        {/* Upload dropdown (Files or Directory) */}
        <div ref={uploadMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setUploadMenuOpen((v) => !v)}
            title={t('toolbar.uploadTooltip')}
            className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload size={13.5} />
            {t('common.upload')}
          </button>
          {uploadMenuOpen && (
            <div className="absolute right-0 mt-1 w-48 py-1 rounded-md bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-slate-700 shadow-lg z-40">
              <button
                type="button"
                onClick={() => {
                  setUploadMenuOpen(false);
                  onUploadFilesClick();
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-blue-600 hover:text-white cursor-pointer"
              >
                {t('toolbar.uploadFiles')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUploadMenuOpen(false);
                  onUploadFolderClick();
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-blue-600 hover:text-white cursor-pointer"
              >
                {t('toolbar.uploadFolder')}
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleHidden}
          title={showHidden ? hint(t('toolbar.hideDotfiles'), 'toggleHidden') : hint(t('toolbar.showDotfiles'), 'toggleHidden')}
          className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors cursor-pointer ${
            showHidden
              ? 'bg-slate-200 dark:bg-slate-700/80 text-slate-900 dark:text-slate-100'
              : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/80 dark:hover:bg-slate-800'
          }`}
        >
          {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
        </button>

        {/* Segmented View Switcher */}
        <div className="flex items-center bg-slate-200/75 dark:bg-slate-800/90 p-0.5 rounded-md ml-0.5">
          <button
            type="button"
            onClick={() => onChangeViewMode('list')}
            title={t('toolbar.listView')}
            className={`h-6 w-6 inline-flex items-center justify-center rounded transition-colors cursor-pointer ${
              viewMode === 'list'
                ? 'bg-white dark:bg-[#252A36] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <List size={13.5} />
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode('grid')}
            title={t('toolbar.gridView')}
            className={`h-6 w-6 inline-flex items-center justify-center rounded transition-colors cursor-pointer ${
              viewMode === 'grid'
                ? 'bg-white dark:bg-[#252A36] text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <LayoutGrid size={13.5} />
          </button>
        </div>
      </div>

      {/* Indeterminate Top Progress Indicator when loading or navigating */}
      {loading && (
        <div className="absolute inset-x-0 bottom-0 h-[2px] bg-blue-500/15 overflow-hidden pointer-events-none">
          <div className="h-full w-1/3 bg-blue-500 rounded-full animate-portside-indeterminate" />
        </div>
      )}
    </div>
  );
}
