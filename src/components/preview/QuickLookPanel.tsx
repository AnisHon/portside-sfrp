import { OfficeViewer } from './OfficeViewer';
import { useHostWindow } from '../common/NativeWindow';
import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  FileText,
  Folder,
  Loader2,
  Maximize2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { BackgroundMediaState, FileEntry, FileProperties, PreviewResponse } from '../../shared/types';
import { formatBytes, formatDateTime } from '../../utils/format';
import { ImageViewer } from './ImageViewer';
import { MediaPlayer } from './MediaPlayer';

interface QuickLookPanelProps {
  mediaVolume?: number;
  sessionId: string;
  entry: FileEntry;
  onClose: () => void;
  onOpenFull: (entry: FileEntry) => void;
  onMinimizeMediaToBackground?: (state: BackgroundMediaState) => void;
}

/**
 * Lightweight, non-blocking macOS-style Quick Look panel triggered by Spacebar.
 * - No full-screen dim backdrop: clicks outside auto-close, arrow keys continue navigating files/folders live.
 * - Browser overlays close on blur. Native windows stay open.
 */
export const QuickLookPanel: React.FC<QuickLookPanelProps> = ({
  sessionId,
  mediaVolume,
  entry,
  onClose,
  onOpenFull,
  onMinimizeMediaToBackground,
}) => {
  const window = useHostWindow();
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [folderProps, setFolderProps] = useState<FileProperties | null>(null);

  const isDir = entry.kind === 'directory' || Boolean(entry.symlinkIsDir);

  // Auto-close on click outside (ignore clicks on file rows so selecting another item updates Quick Look smoothly!)
  useEffect(() => {
    if (window !== globalThis.window) {
      const onKey = (event: KeyboardEvent) => {
        const space = event.key === ' ' && event.target === window.document.body;
        if (event.key === 'Escape' || (space && !window.document.querySelector('audio, video'))) onClose();
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      // Clicking directly on a file entry updates selection -> let Quick Look follow or close if outside file canvas
      if (target.closest('[data-entry-path]')) return;
      onClose();
    };
    const onWindowBlur = () => {
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [onClose]);

  // Fetch fast lightweight preview whenever entry changes
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    setPreview(null);
    setFolderProps(null);

    if (isDir) {
      api
        .getProperties(sessionId, entry.path, false, signal)
        .then((res) => {
          if (!signal.aborted) setFolderProps(res);
        })
        .catch((err) => {
          if (!signal.aborted) setError(err instanceof Error ? err.message : t('quickLook.loadFailed'));
        })
        .finally(() => {
          if (!signal.aborted) setLoading(false);
        });
      return () => {
        controller.abort();
      };
    }

    api
      .previewFile(sessionId, entry.path, 'auto', false, signal)
      .then((res) => {
        if (!signal.aborted) setPreview(res);
      })
      .catch((err) => {
        if (!signal.aborted) setError(err instanceof Error ? err.message : t('quickLook.loadFailed'));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [sessionId, entry.path, isDir]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={entry.name}
      className="fixed top-14 right-6 z-40 w-[520px] max-w-[calc(100vw-2rem)] h-[460px] max-h-[calc(100vh-7rem)] rounded-xl border border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden"
    >
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 shrink-0">
        <div className="min-w-0 flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate" title={entry.name}>
            {entry.name}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
            {isDir ? t('fileKinds.folder') : formatBytes(entry.size)}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!isDir && (
            <button
              type="button"
              onClick={() => onOpenFull(entry)}
              title={t('quickLook.openFull')}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t('quickLook.openFull')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title={t('common.close')}
            className="window-close p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Look Body */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
            <span>{t('common.loading')}</span>
          </div>
        ) : error ? (
          <div className="flex-1 flex items-center justify-center px-6 text-center text-xs text-red-500">
            {error}
          </div>
        ) : isDir ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <Folder className="w-16 h-16 text-blue-500 fill-blue-500/20" />
            <div className="text-sm font-semibold text-slate-800 dark:text-slate-100 max-w-full truncate">
              {entry.name}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {folderProps?.itemCount !== undefined
                ? t('quickLook.folderItems', { count: folderProps.itemCount })
                : t('fileKinds.folder')}
              {' · '}
              {entry.octal}
            </div>
            <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono truncate max-w-full">
              {formatDateTime(entry.mtime)}
            </div>
          </div>
        ) : !preview ? null : preview.policy === 'reject' || preview.policy === 'confirm' ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <FileText className="w-12 h-12 text-slate-400" />
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {formatBytes(entry.size)} · {preview.mimeType}
            </div>
            <button
              type="button"
              onClick={() => onOpenFull(entry)}
              className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
            >
              {t('quickLook.openFull')}
            </button>
          </div>
        ) : preview.kind === 'office' ? (
          <OfficeViewer key={entry.path} data={preview.office} />
        ) : preview.kind === 'image' && preview.streamUrl ? (
          <ImageViewer
            src={preview.streamUrl}
            alt={entry.name}
            sessionId={sessionId}
            filePath={entry.path}
            fileSize={entry.size}
            compact
          />
        ) : (preview.kind === 'audio' || preview.kind === 'video') && preview.streamUrl ? (
          <MediaPlayer
            initialState={{ volume: mediaVolume }}
            sessionId={sessionId}
            entry={entry}
            kind={preview.kind}
            streamUrl={preview.streamUrl}
            compact
            onMinimizeToBackground={onMinimizeMediaToBackground && ((state) => {
              onMinimizeMediaToBackground?.(state);
              onClose();
            })}
          />
        ) : preview.kind === 'pdf' && preview.streamUrl ? (
          <iframe src={preview.streamUrl} title={entry.name} className="w-full h-full border-0 bg-slate-100" />
        ) : preview.kind === 'archive' ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
            <Archive className="w-14 h-14 text-amber-500" />
            <div className="text-sm font-medium text-slate-800 dark:text-slate-100">{entry.name}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              {formatBytes(entry.size)} · {entry.extension.toUpperCase()}
            </div>
            <button
              type="button"
              onClick={() => onOpenFull(entry)}
              className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
            >
              {t('quickLook.browseArchive')}
            </button>
          </div>
        ) : preview.kind === 'text' || preview.kind === 'markdown' ? (
          <pre className="flex-1 overflow-auto p-3.5 text-[11px] leading-relaxed font-mono text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words bg-slate-50/70 dark:bg-slate-950/60">
            {(preview.content || '').slice(0, 16000)}
          </pre>
        ) : (
          <pre className="flex-1 overflow-auto p-3.5 text-[10px] leading-relaxed font-mono text-slate-600 dark:text-slate-300 bg-slate-50/70 dark:bg-slate-950/60">
            {(preview.hexPreview || '').slice(0, 8000)}
          </pre>
        )}
      </div>
    </div>
  );
};
