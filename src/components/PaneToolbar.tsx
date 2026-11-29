import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Eye,
  EyeOff,
  FilePlus2,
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
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { SessionInfo } from '../shared/types';
import { splitBreadcrumbs } from '../utils/format';

interface PaneToolbarProps {
  paneId: string;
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

export function PaneToolbar({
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
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(currentPath);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const uploadMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPathDraft(currentPath);
  }, [currentPath]);

  useEffect(() => {
    if (focusPathSignal > 0) {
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

  const crumbs = splitBreadcrumbs(currentPath);

  return (
    <div className="px-2.5 py-2 bg-[#F8F9FB] dark:bg-[#151820] border-b border-slate-200 dark:border-slate-800/90 flex flex-wrap items-center gap-2 shrink-0 select-none">
      {/* Navigation Arrows */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          disabled={!canGoBack}
          onClick={onGoBack}
          title={t('toolbar.back')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          disabled={!canGoForward}
          onClick={onGoForward}
          title={t('toolbar.forward')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          disabled={currentPath === '/'}
          onClick={onGoUp}
          title={t('toolbar.up')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          title={t('toolbar.refresh')}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw size={13.5} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Breadcrumb / Editable Path Bar */}
      <div className="flex-1 min-w-[200px] h-7 rounded-md bg-white dark:bg-[#1B1F28] border border-slate-200 dark:border-slate-700/80 flex items-center px-2 overflow-hidden">
        {editingPath ? (
          <form
            className="flex-1 flex items-center"
            onSubmit={(e) => {
              e.preventDefault();
              setEditingPath(false);
              if (pathDraft.trim()) onNavigate(pathDraft.trim());
            }}
          >
            <input
              ref={pathInputRef}
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              onBlur={() => setEditingPath(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setPathDraft(currentPath);
                  setEditingPath(false);
                }
              }}
              className="w-full text-[12.5px] font-mono bg-transparent text-slate-900 dark:text-slate-100 outline-none"
              placeholder="/path/to/directory"
            />
          </form>
        ) : (
          <div
            onClick={() => {
              setEditingPath(true);
              setTimeout(() => {
                pathInputRef.current?.focus();
                pathInputRef.current?.select();
              }, 0);
            }}
            title={t('toolbar.editPathTooltip')}
            className="flex-1 flex items-center gap-0.5 overflow-x-auto text-[12.5px] cursor-text min-w-0"
          >
            <span className="text-[11.5px] text-slate-400 dark:text-slate-500 mr-1.5 whitespace-nowrap shrink-0">
              {session?.type === 'sftp' ? session.label : t('app.localShort')}
            </span>
            {crumbs.map((c, idx) => (
              <div key={c.path} className="flex items-center shrink-0">
                {idx > 0 && <ChevronRight size={12} className="text-slate-400 mx-0.5 shrink-0" />}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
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
            ))}
          </div>
        )}
      </div>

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
          title={t('toolbar.newFolder')}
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
          title={t('toolbar.openInTerminal')}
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
          title={showHidden ? t('toolbar.hideDotfiles') : t('toolbar.showDotfiles')}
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
    </div>
  );
}
