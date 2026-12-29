import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Info,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { MediaMetadata } from '../../shared/types';
import { formatBytes } from '../../utils/format';

interface ImageViewerProps {
  src: string;
  alt: string;
  sessionId?: string;
  filePath?: string;
  fileSize?: number;
  compact?: boolean;
}

type BgMode = 'checker' | 'dark' | 'light';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;

export const ImageViewer: React.FC<ImageViewerProps> = ({
  src,
  alt,
  sessionId,
  filePath,
  fileSize,
  compact = false,
}) => {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [fitMode, setFitMode] = useState(true);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [bgMode, setBgMode] = useState<BgMode>('checker');
  const [showInfo, setShowInfo] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [meta, setMeta] = useState<MediaMetadata | null>(null);

  // Reset transform when image src changes
  useEffect(() => {
    setScale(1);
    setFitMode(true);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
    setMeta(null);
  }, [src]);

  // Fetch EXIF / header metadata in background
  useEffect(() => {
    if (!sessionId || !filePath) return;
    let cancelled = false;
    api
      .getMediaMetadata(sessionId, filePath)
      .then((res) => {
        if (!cancelled) setMeta(res);
      })
      .catch(() => {
        // Ignore metadata errors
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, filePath]);

  const applyZoom = useCallback((nextScale: number) => {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(nextScale.toFixed(3))));
    setFitMode(false);
    setScale(clamped);
    if (clamped <= 1) {
      setOffset({ x: 0, y: 0 });
    }
  }, []);

  const zoomIn = useCallback(() => {
    applyZoom((fitMode ? 1 : scale) * 1.25);
  }, [applyZoom, fitMode, scale]);

  const zoomOut = useCallback(() => {
    applyZoom((fitMode ? 1 : scale) / 1.25);
  }, [applyZoom, fitMode, scale]);

  const resetFit = useCallback(() => {
    setFitMode(true);
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const actualSize = useCallback(() => {
    setFitMode(false);
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  // Wheel zoom + macOS trackpad pinch (ctrlKey + wheel) + Safari/WebKit gesturechange
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const factor = e.ctrlKey
        ? Math.exp(-e.deltaY * 0.012)
        : e.deltaY < 0
          ? 1.14
          : 1 / 1.14;
      setFitMode(false);
      setScale((prev) => {
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((prev * factor).toFixed(3))));
        if (next <= 1) setOffset({ x: 0, y: 0 });
        return next;
      });
    };

    let gestureBaseScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureBaseScale = scale;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number };
      if (typeof ge.scale === 'number') {
        applyZoom(gestureBaseScale * ge.scale);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart as EventListener);
    el.addEventListener('gesturechange', onGestureChange as EventListener);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart as EventListener);
      el.removeEventListener('gesturechange', onGestureChange as EventListener);
    };
  }, [applyZoom, scale]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (fitMode && scale <= 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy });
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const handleDoubleClick = () => {
    if (fitMode || scale < 1.8) {
      setFitMode(false);
      setScale(2);
      setOffset({ x: 0, y: 0 });
    } else {
      resetFit();
    }
  };

  const width = naturalSize?.w || meta?.width;
  const height = naturalSize?.h || meta?.height;
  const cameraText = [meta?.cameraMake, meta?.cameraModel]
    .filter(Boolean)
    .reduce<string[]>((acc, item) => {
      if (item && !acc.some((x) => item.toLowerCase().includes(x.toLowerCase()))) {
        acc.push(item);
      }
      return acc;
    }, [])
    .join(' ');
  const exifSummaryParts = [
    width && height ? `${width} × ${height}` : null,
    meta?.format || null,
    fileSize !== undefined ? formatBytes(fileSize) : null,
    meta?.aperture || null,
    meta?.shutterSpeed || null,
    meta?.iso ? `ISO ${meta.iso}` : null,
    meta?.focalLength || null,
  ].filter(Boolean);

  const stageBgClass =
    bgMode === 'dark'
      ? 'bg-neutral-950'
      : bgMode === 'light'
        ? 'bg-neutral-100'
        : 'bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:16px_16px] bg-slate-100 dark:bg-slate-900';

  const zoomPercent = Math.round(scale * 100);

  return (
    <div className="relative flex flex-col w-full h-full min-h-0 select-none">
      {/* Main Interactive Stage */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        className={`relative flex-1 min-h-0 overflow-hidden flex items-center justify-center ${stageBgClass} ${
          !fitMode && scale > 1 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
        }`}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth && img.naturalHeight) {
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }
          }}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
            transition: dragging ? 'none' : 'transform 120ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
          className={
            fitMode
              ? 'max-w-[92%] max-h-[92%] object-contain shadow-sm rounded'
              : 'max-w-none max-h-none shadow-md'
          }
        />

        {/* EXIF / Metadata Drawer */}
        {showInfo && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute top-3 right-3 z-20 w-64 rounded-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-lg p-3 text-xs text-slate-700 dark:text-slate-200 space-y-1.5"
          >
            <div className="font-semibold text-slate-900 dark:text-slate-100 pb-1 border-b border-slate-200 dark:border-slate-800">
              {t('media.imageInfo')}
            </div>
            {width && height && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.dimensions')}</span>
                <span className="font-mono tabular-nums">{width} × {height} px</span>
              </div>
            )}
            {meta && <button className="text-blue-500 hover:underline" onClick={() =>
              void navigator.clipboard.writeText(JSON.stringify(meta, null, 2)).catch(() => {})}>{t('tools.copyMeta')}</button>}
            {meta?.format && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.format')}</span>
                <span className="font-mono">{meta.format}{meta.bitDepth ? ` · ${meta.bitDepth}-bit` : ''}</span>
              </div>
            )}
            {fileSize !== undefined && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('preview.size')}</span>
                <span className="font-mono tabular-nums">{formatBytes(fileSize)}</span>
              </div>
            )}
            {cameraText && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.camera')}</span>
                <span className="truncate text-right" title={cameraText}>{cameraText}</span>
              </div>
            )}
            {meta?.lens && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.lens')}</span>
                <span className="truncate text-right" title={meta.lens}>{meta.lens}</span>
              </div>
            )}
            {(meta?.aperture || meta?.shutterSpeed || meta?.iso || meta?.focalLength) && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.exposure')}</span>
                <span className="font-mono tabular-nums text-right">
                  {[meta.focalLength, meta.aperture, meta.shutterSpeed, meta.iso ? `ISO ${meta.iso}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            )}
            {meta?.dateTaken && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">{t('media.dateTaken')}</span>
                <span className="font-mono tabular-nums">{meta.dateTaken}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Control Bar */}
      <div
        className={`flex items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'
        }`}
      >
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={zoomOut}
            title={t('media.zoomOut')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-11 text-center text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {fitMode ? t('media.fitShort') : `${zoomPercent}%`}
          </span>
          <button
            type="button"
            onClick={zoomIn}
            title={t('media.zoomIn')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>

          <div className="h-3.5 w-px bg-slate-200 dark:bg-slate-700 mx-1" />

          <button
            type="button"
            onClick={resetFit}
            title={t('media.fitToWindow')}
            className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
              fitMode
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Minimize className="w-3 h-3 inline mr-1" />
            {t('media.fitShort')}
          </button>
          <button
            type="button"
            onClick={actualSize}
            title={t('media.actualSize')}
            className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
              !fitMode && scale === 1
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Maximize className="w-3 h-3 inline mr-1" />
            1:1
          </button>

          <div className="h-3.5 w-px bg-slate-200 dark:bg-slate-700 mx-1" />

          <button
            type="button"
            onClick={() => setRotation((r) => (r - 90) % 360)}
            title={t('media.rotateLeft')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            title={t('media.rotateRight')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Clean unboxed metadata summary */}
        {!compact && exifSummaryParts.length > 0 && (
          <div className="hidden md:block text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
            {exifSummaryParts.join(' · ')}
          </div>
        )}

        <div className="flex items-center gap-1 shrink-0">
          {!compact && (
            <button
              type="button"
              onClick={() =>
                setBgMode((m) => (m === 'checker' ? 'dark' : m === 'dark' ? 'light' : 'checker'))
              }
              title={t('media.toggleBackground')}
              className="px-2 py-1 rounded text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {bgMode === 'checker'
                ? t('media.bgChecker')
                : bgMode === 'dark'
                  ? t('media.bgDark')
                  : t('media.bgLight')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowInfo((v) => !v)}
            title={t('media.imageInfo')}
            className={`p-1.5 rounded transition-colors ${
              showInfo
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
