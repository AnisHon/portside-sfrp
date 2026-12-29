import { DataPreview, PdfPreview } from './DataPreview';
import { isDatabase } from '../../shared/office';
import { OfficeViewer } from './OfficeViewer';
import { useHostWindow } from '../common/NativeWindow';
import {
  AlertTriangle,
  Binary,
  Check,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type {
  BackgroundMediaState,
  FileEntry,
  FileOpenPreferences,
  OpenMode,
  PreviewResponse,
  SafetyPrepareRequest,
} from '../../shared/types';
import { formatBytes, formatDateTime, getOpenModeOptions } from '../../utils/format';
import { ArchiveViewer } from './ArchiveViewer';
import { CodeViewer } from './CodeViewer';
import { CustomSelect } from '../common/CustomSelect';
import { ImageViewer } from './ImageViewer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { MediaPlayer, type MediaPlaybackSnapshot } from './MediaPlayer';

interface PreviewModalProps {
  sessionId: string;
  entry: FileEntry;
  initialMode: OpenMode;
  darkMode: boolean;
  preferences: FileOpenPreferences;
  initialMediaState?: Partial<MediaPlaybackSnapshot> | null;
  onMinimizeToBackground?: (state: BackgroundMediaState) => void;
  onClose: () => void;
  onSaved: () => void;
  onDownload: (entry: FileEntry) => void;
  onSetDefaultMode: (ext: string, mode: OpenMode) => void;
  onOpenSettings: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRequestWriteAuth: (req: SafetyPrepareRequest) => Promise<string | null>;
}

const PREVIEW_VIEW_MODES: OpenMode[] = ['archive', 'markdown', 'code', 'editor', 'image', 'media', 'office', 'pdf', 'hex'];

export function PreviewModal({
  sessionId,
  entry,
  initialMode,
  darkMode,
  preferences,
  initialMediaState,
  onMinimizeToBackground,
  onClose,
  onSaved,
  onDownload,
  onSetDefaultMode,
  onOpenSettings,
  onNotify,
  onRequestWriteAuth,
}: PreviewModalProps) {
  const window = useHostWindow();
  const document = window.document;
  const { t } = useI18n();
  const [activeMode, setActiveMode] = useState<OpenMode>(initialMode);
  const [confirmed, setConfirmed] = useState(false);
  const [data, setData] = useState<PreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktop = globalThis.window.portsideDesktop;
  const [external, setExternal] = useState<{ id: string; original: string } | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const modalBoxRef = useRef<HTMLDivElement>(null);

  const loadingMoreRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const previewSeqRef = useRef(0);

  useEffect(() => {
    setActiveMode(initialMode);
    setConfirmed(false);
  }, [initialMode, entry.path]);

  useEffect(() => {
    const controller = new AbortController();
    requestRef.current = controller;
    const seq = ++previewSeqRef.current;
    loadingMoreRef.current = false;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    api
      .previewFile(sessionId, entry.path, activeMode, confirmed, controller.signal)
      .then((res) => {
        if (seq !== previewSeqRef.current) return;
        setStartOffset(0);
        setJump(0);
        setData(res);
        setDraft(res.content ?? '');
      })
      .catch((err) => {
        if (seq !== previewSeqRef.current) return;
        setError(err instanceof Error ? err.message : t('previewModal.loadFailed'));
      })
      .finally(() => {
        if (seq === previewSeqRef.current) setLoading(false);
      });
    return () => {
      previewSeqRef.current++;
      controller.abort();
    };
    // Changing UI language must not discard a draft or restart a stream.
  }, [sessionId, entry.path, activeMode, confirmed]);

  const [jump, setJump] = useState(0);
  const [startOffset, setStartOffset] = useState(0);
  const loadNextChunk = useCallback(async (offset?: number) => {
    if (!data || (offset === undefined && (!data.hasMore || data.nextOffset === undefined))) return;
    if (loadingMoreRef.current) return;

    const seq = previewSeqRef.current;
    const chunkMode: 'text' | 'hex' = activeMode === 'hex' || data.kind === 'binary' ? 'hex' : 'text';
    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const chunk = await api.previewFileChunk(
        sessionId,
        entry.path,
        chunkMode,
        offset ?? data.nextOffset!,
        offset !== undefined ? 65536 : data.chunkSize,
        requestRef.current?.signal
      );
      if (seq !== previewSeqRef.current) return;
      if (offset !== undefined) setStartOffset(offset);
      setData((prev) => {
        if (prev && offset !== undefined) return {
          ...prev, policy: 'load', chunked: true, hexPreview: chunk.hexPreview, content: chunk.content,
          loadedBytes: chunk.nextOffset, nextOffset: chunk.nextOffset, hasMore: chunk.hasMore, truncated: chunk.hasMore,
        };
        if (!prev) return prev;
        if (chunkMode === 'hex') {
          const appendedHex = prev.hexPreview
            ? `${prev.hexPreview}\n${chunk.hexPreview ?? ''}`
            : chunk.hexPreview ?? '';
          return {
            ...prev,
            hexPreview: appendedHex,
            loadedBytes: chunk.nextOffset,
            nextOffset: chunk.nextOffset,
            hasMore: chunk.hasMore,
            truncated: chunk.hasMore,
          };
        }
        const appendedText = (prev.content ?? '') + (chunk.content ?? '');
        return {
          ...prev,
          content: appendedText,
          loadedBytes: chunk.nextOffset,
          nextOffset: chunk.nextOffset,
          hasMore: chunk.hasMore,
          truncated: chunk.hasMore,
        };
      });
    } catch (err) {
      if (seq === previewSeqRef.current) {
        onNotify(err instanceof Error ? err.message : t('previewModal.loadFailed'), 'error');
      }
    } finally {
      if (seq === previewSeqRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [data, activeMode, sessionId, entry.path, onNotify, t]);

  const handleContainerScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!data?.chunked || !data.hasMore || loadingMoreRef.current) return;
    const el = e.currentTarget;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 360) {
      void loadNextChunk();
    }
  };

  const isEditableEditor = activeMode === 'editor' && data?.policy === 'load' && Boolean(data?.editable) && !data?.chunked;
  const dirty = isEditableEditor && draft !== (data?.content ?? '');

  const editOutside = async () => {
    if (!desktop) return;
    setSaving(true);
    try {
      if (!external) {
        setExternal({ id: await desktop.edit(draft), original: draft });
      } else if (draft === external.original || window.confirm(t('previewModal.replaceDraft'))) {
        setDraft(await desktop.readEdit(external.id));
        setExternal(null);
      }
    } catch {
      onNotify(t('previewModal.externalError'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      let original = data?.content ?? '';
      if (sessionId !== 'local') {
        const current = await api.previewFile(sessionId, entry.path, 'editor', true);
        if (!current.editable || current.chunked || typeof current.content !== 'string') throw new Error('EDIT_CONFLICT');
        if (current.content !== original) {
          if (!window.confirm(t('previewModal.remoteChanged'))) return;
          original = current.content;
        }
      }
      const token = await onRequestWriteAuth({
        operation: 'write',
        sessionId,
        paths: [entry.path],
      });
      if (!token) return;
      await api.writeTextFile(sessionId, entry.path, draft, token, original);
      setData((prev) => (prev ? { ...prev, content: draft, size: new Blob([draft]).size } : prev));
      onSaved();
      onNotify(t('toast.fileSaved', { name: entry.name }));
    } catch (err) {
      onNotify(err instanceof Error && err.message === 'EDIT_CONFLICT' ? t('previewModal.editConflict')
        : err instanceof Error ? err.message : t('toast.fileSaveFailed'), 'error');
    } finally {
      setSaving(false);
    }
  }, [sessionId, entry.path, entry.name, data?.content, window, draft, onSaved, onNotify, onRequestWriteAuth, t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inEditable = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT');
      if (e.key === 'Escape') onClose();
      if (e.key === ' ' && !inEditable && window === globalThis.window) {
        e.preventDefault();
        onClose();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && isEditableEditor) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isEditableEditor, handleSave, onClose]);

  const ext = entry.extension.toLowerCase();
  const tail = ext === 'log' && entry.size > 65536 && activeMode !== 'editor' && (
    <button className="px-2 py-1 text-blue-500 text-xs" disabled={loadingMore}
      onClick={() => void loadNextChunk(entry.size - 65536)}>{t('tools.tail')}</button>
  );
  const currentDefaultForExt = ext ? preferences.extensionMap[ext] : undefined;
  const isAlreadyDefault = Boolean(ext && currentDefaultForExt === activeMode);

  const loadedBytes = data?.loadedBytes ?? 0;
  const totalBytes = data?.size ?? entry.size;
  const loadedPct = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 100;

  const renderChunkFooter = () => {
    if (!data?.chunked) return null;
    return (
      <div className="mt-4 pt-3 pb-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        {loadingMore ? (
          <span className="inline-flex items-center gap-2 text-blue-600 dark:text-blue-400">
            <Loader2 size={14} className="animate-spin" />
            {t('previewModal.loadingNextChunk')}
          </span>
        ) : data.hasMore ? (
          <button
            type="button"
            onClick={() => void loadNextChunk()}
            className="px-3.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium cursor-pointer"
          >
            {t('previewModal.loadMoreChunkBtn', { size: formatBytes(data.chunkSize || 256 * 1024) })}
          </button>
        ) : (
          <span>{t('previewModal.allChunksLoaded', { total: formatBytes(totalBytes) })}</span>
        )}
      </div>
    );
  };

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      try {
        if (next && modalBoxRef.current?.requestFullscreen) {
          void modalBoxRef.current.requestFullscreen().catch(() => {});
        } else if (!next && document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      } catch {
        // Fallback cleanly to full-viewport CSS fullscreen
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen((cur) => (cur ? false : cur));
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        if (!e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          toggleFullscreen();
        }
      } else if (e.key === 'Escape' && isFullscreen) {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isFullscreen, toggleFullscreen]);

  return (
    <div
      className={`fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center ${
        isFullscreen ? 'p-0' : 'p-5'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalBoxRef}
        className={`w-full bg-white dark:bg-[#171B24] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden transition-all ${
          isFullscreen ? 'max-w-none h-screen rounded-none border-0' : 'max-w-[980px] h-[85vh] rounded-xl'
        }`}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {entry.name}
              {dirty ? ` · ${t('previewModal.unsaved')}` : ''}
            </div>
            <div className="text-[11.5px] text-slate-500 dark:text-slate-400 flex items-center gap-2 font-mono tabular-nums truncate mt-0.5">
              <span>{formatBytes(entry.size)}</span>
              <span aria-hidden="true">·</span>
              <span>{entry.permissions}</span>
              <span aria-hidden="true">·</span>
              <span>{formatDateTime(entry.mtime)}</span>
              {data?.mimeType && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{data.mimeType}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Open With Mode Selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {t('previewModal.openWithLabel')}
              </span>
              <CustomSelect<OpenMode>
                value={activeMode}
                size="sm"
                menuMinWidth={210}
                ariaLabel={t('previewModal.openWithLabel')}
                options={getOpenModeOptions(t)
                  .filter((o) => PREVIEW_VIEW_MODES.includes(o.id))
                  .map((opt) => ({
                    value: opt.id,
                    label: opt.label,
                    description: opt.description,
                  }))}
                onChange={(nextMode) => {
                  setConfirmed(false);
                  setActiveMode(nextMode);
                }}
              />
            </div>

            {ext && (
              <button
                type="button"
                disabled={isAlreadyDefault}
                onClick={() => onSetDefaultMode(ext, activeMode)}
                title={t('previewModal.setAsExtDefaultTooltip', { ext })}
                className={`h-7 px-2.5 text-xs rounded-md border inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                  isAlreadyDefault
                    ? 'border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 cursor-default'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                }`}
              >
                {isAlreadyDefault ? (
                  <>
                    <Check size={12} />
                    {t('previewModal.extDefaultActive', { ext })}
                  </>
                ) : (
                  <>{t('previewModal.setAsExtDefault', { ext })}</>
                )}
              </button>
            )}

            {isEditableEditor && desktop && sessionId !== 'local' && (
              <button type="button" disabled={saving || loading} onClick={() => void editOutside()}
                className="h-7 px-3 text-xs rounded-md border border-slate-400 whitespace-nowrap">
                {t(external ? 'previewModal.importDraft' : 'previewModal.externalEdit')}
              </button>
            )}
            {isEditableEditor && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="h-7 inline-flex items-center gap-1.5 px-3 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <Save size={13} />
                {saving ? t('common.saving') : t('previewModal.saveBtn')}
              </button>
            )}

            <button
              type="button"
              onClick={onOpenSettings}
              title={t('previewModal.manageDefaultsTooltip')}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <SlidersHorizontal size={13} />
            </button>

            <button
              type="button"
              onClick={() => onDownload(entry)}
              className="h-7 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <Download size={13} />
              {t('common.download')}
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? t('preview.exitFullscreen') : t('preview.fullscreen')}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="window-close p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          onScroll={handleContainerScroll}
          className="flex-1 overflow-auto bg-[#FAFBFD] dark:bg-[#11141B]"
        >
          {loading ? (
            <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 size={15} className="animate-spin" />
              {t('previewModal.loadingContent')}
            </div>
          ) : error ? (
            <div className="h-full flex items-center justify-center text-xs text-red-600 dark:text-red-400 p-6">
              {error}
            </div>
          ) : !data ? null : data.policy === 'reject' ? (
            /* Hard Rejection for Oversized Files / Images */
            <div className="h-full flex items-center justify-center p-8">
              <div className="max-w-md w-full rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-[#181C25] p-6 text-center shadow-sm">
                <div className="w-11 h-11 rounded-full bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto mb-3.5">
                  <ShieldAlert size={22} />
                </div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {t('previewModal.oversizedRejectTitle')} {tail}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-5">
                  {data.kind === 'image'
                    ? t('previewModal.oversizedRejectImageDesc', {
                        size: formatBytes(data.size),
                        limit: formatBytes(data.hardLimit || 50 * 1024 * 1024),
                      })
                    : data.kind === 'office' || data.kind === 'pdf'
                      ? t(data.kind === 'office' ? 'office.oversizedReject' : 'previewModal.oversizedRejectPdfDesc', {
                          size: formatBytes(data.size),
                          limit: formatBytes(data.hardLimit || 100 * 1024 * 1024),
                        })
                      : t('previewModal.oversizedRejectTextDesc', {
                          size: formatBytes(data.size),
                          limit: formatBytes(data.hardLimit || 50 * 1024 * 1024),
                        })}
                </p>
                <div className="flex items-center justify-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => onDownload(entry)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Download size={13.5} />
                    {t('common.download')}
                  </button>
                  {data.kind !== 'image' && data.kind !== 'pdf' && data.kind !== 'office' && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmed(false);
                        setActiveMode('hex');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Binary size={13.5} />
                      {t('previewModal.switchToHexBtn')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : data.policy === 'confirm' ? (
            /* Interactive Confirmation for Moderately Large Files */
            <div className="h-full flex items-center justify-center p-8">
              <div className="max-w-md w-full rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-[#181C25] p-6 text-center shadow-sm">
                <div className="w-11 h-11 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto mb-3.5">
                  <AlertTriangle size={22} />
                </div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {t('previewModal.largeConfirmTitle')}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-5">
                  {data.kind === 'image'
                    ? t('previewModal.largeConfirmImageDesc', {
                        size: formatBytes(data.size),
                        threshold: formatBytes(data.confirmThreshold || 15 * 1024 * 1024),
                      })
                    : data.kind === 'office' || data.kind === 'pdf'
                      ? t(data.kind === 'office' ? 'office.largeConfirm' : 'previewModal.largeConfirmPdfDesc', {
                          size: formatBytes(data.size),
                          threshold: formatBytes(data.confirmThreshold || 25 * 1024 * 1024),
                        })
                      : t('previewModal.largeConfirmTextDesc', {
                          size: formatBytes(data.size),
                          threshold: formatBytes(data.confirmThreshold || 512 * 1024),
                          chunkSize: formatBytes(data.chunkSize || 256 * 1024),
                        })}
                </p>
                <div className="flex items-center justify-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setConfirmed(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    {data.chunked ? t('previewModal.continueScrollBtn') : t('previewModal.continueViewBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDownload(entry)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download size={13.5} />
                    {t('common.download')}
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2 text-xs font-medium rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            </div>
          ) : data.kind === 'office' ? (
            <div className="flex flex-col h-full">
              {isDatabase(ext) && <p className="text-xs p-2">{t('tools.snapshot')}</p>}
              <div className="flex-1 min-h-0"><OfficeViewer key={entry.path} data={data.office} /></div>
            </div>
          ) : activeMode === 'archive' || data.kind === 'archive' ? (
            <ArchiveViewer
              sessionId={sessionId}
              archivePath={entry.path}
              archiveName={entry.name}
              darkMode={darkMode}
              onNotify={onNotify}
            />
          ) : activeMode === 'image' || data.kind === 'image' ? (
            data.streamUrl ? (
              <ImageViewer
                src={data.streamUrl}
                alt={entry.name}
                sessionId={sessionId}
                filePath={entry.path}
                fileSize={entry.size}
              />
            ) : null
          ) : activeMode === 'media' || data.kind === 'audio' || data.kind === 'video' ? (
            data.streamUrl ? (
              <MediaPlayer
                sessionId={sessionId}
                entry={entry}
                kind={data.kind === 'audio' ? 'audio' : 'video'}
                streamUrl={data.streamUrl}
                initialState={initialMediaState ?? { volume: preferences.mediaVolume }}
                isModalFullscreen={isFullscreen}
                onToggleModalFullscreen={toggleFullscreen}
                onMinimizeToBackground={
                  onMinimizeToBackground
                    ? (state) => {
                        onMinimizeToBackground(state);
                        onClose();
                      }
                    : undefined
                }
              />
            ) : null
          ) : activeMode === 'pdf' || data.kind === 'pdf' ? (
            <PdfPreview url={data.streamUrl} name={entry.name} />
          ) : activeMode === 'hex' || data.kind === 'binary' ? (
            <div className="p-5">
              <div className="text-xs text-slate-500 dark:text-slate-400 mb-3 font-mono tabular-nums">
                <form onSubmit={event => { event.preventDefault(); void loadNextChunk(jump); }}>
                  <label>{t('tools.offset')} <input type="number" min={0} max={Math.max(0, entry.size - 1)}
                    value={jump} onChange={e => setJump(Number(e.target.value))} className="border rounded px-2" /></label>
                  <button disabled={loadingMore} className="px-3 text-blue-500">↵</button>
                </form>
                {startOffset > 0 ? formatBytes(startOffset) + ' – ' + formatBytes(loadedBytes) : t('previewModal.hexHeader', {
                  loaded: formatBytes(loadedBytes || Math.min(entry.size, 16 * 1024)),
                  total: formatBytes(totalBytes),
                })}
              </div>
              <pre className="p-4 rounded-lg bg-slate-900 text-slate-200 font-mono text-[11.5px] leading-5 overflow-x-auto">
                {data.hexPreview || t('common.emptyFile')}
              </pre>
              {renderChunkFooter()}
            </div>
          ) : activeMode === 'editor' ? (
            data.chunked ? (
              <div className="h-full flex flex-col">
                <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300 shrink-0">
                  {t('previewModal.editorTruncated')}
                </div>
                <div className="flex-1 min-h-0">
                  <CodeViewer
                    code={data.content ?? ''}
                    language="plaintext"
                    chunked={Boolean(data.chunked)}
                    loadedBytes={loadedBytes}
                    totalBytes={totalBytes}
                    chunkSize={data.chunkSize}
                    hasMore={Boolean(data.hasMore)}
                    loadingMore={loadingMore}
                    onLoadMore={() => void loadNextChunk()}
                  />
                </div>
              </div>
            ) : (
              <div className="h-full flex flex-col">
                <textarea
                  value={draft}
                  readOnly={!data.editable}
                  onChange={(e) => setDraft(e.target.value)}
                  spellCheck={false}
                  className="flex-1 w-full p-4 font-mono text-[12.5px] leading-6 bg-white dark:bg-[#11141B] text-slate-900 dark:text-slate-100 outline-none resize-none"
                />
              </div>
            )
          ) : activeMode === 'markdown' || data.kind === 'markdown' ? (
            <div className="min-h-full bg-white dark:bg-[#141821]">
              {data.chunked && (
                <div className="px-6 py-2 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300">
                  {t('previewModal.markdownTruncated', {
                    loaded: formatBytes(loadedBytes),
                    total: formatBytes(totalBytes),
                    pct: loadedPct,
                  })}
                </div>
              )}
              <MarkdownRenderer content={data.content ?? ''} darkMode={darkMode} />
              {renderChunkFooter()}
            </div>
          ) : !data.chunked && ['csv', 'tsv', 'json'].includes(ext) && (data.content?.length ?? 0) <= 524288 ? (
            <DataPreview key={entry.path} text={data.content ?? ''} ext={ext} name={entry.name}>
              <CodeViewer code={data.content ?? ''} language={data.language} />
            </DataPreview>
          ) : (
            <div className="h-full flex flex-col">
              {data.chunked && (
                <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-300 shrink-0">
                  {startOffset > 0 ? formatBytes(startOffset) + ' – ' + formatBytes(loadedBytes) : t('previewModal.codeTruncated', {
                    loaded: formatBytes(loadedBytes),
                    total: formatBytes(totalBytes),
                    pct: loadedPct,
                  })}
                </div>
              )}
              {tail}
              <div className="flex-1 min-h-0">
                <CodeViewer
                  code={data.content ?? ''}
                  language={data.language}
                  chunked={Boolean(data.chunked)}
                  loadedBytes={loadedBytes}
                  totalBytes={totalBytes}
                  chunkSize={data.chunkSize}
                  hasMore={Boolean(data.hasMore)}
                  loadingMore={loadingMore}
                  onLoadMore={() => void loadNextChunk()}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
