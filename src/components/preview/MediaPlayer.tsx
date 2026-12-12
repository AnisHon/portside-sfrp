import { defaultPreferences } from '../../shared/preferences';
import { useHostWindow } from '../common/NativeWindow';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Disc3,
  FastForward,
  Info,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Rewind,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { BackgroundMediaState, FileEntry, MediaMetadata } from '../../shared/types';
import { formatBytes } from '../../utils/format';

export interface MediaPlaybackSnapshot {
  currentTime: number;
  playing: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  loop: boolean;
  metadata?: MediaMetadata | null;
}

interface MediaPlayerProps {
  sessionId: string;
  entry: FileEntry;
  kind: 'audio' | 'video';
  streamUrl: string;
  compact?: boolean;
  initialState?: Partial<MediaPlaybackSnapshot> | null;
  onMinimizeToBackground?: (state: BackgroundMediaState) => void;
  onToggleModalFullscreen?: () => void;
  isModalFullscreen?: boolean;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const MediaPlayer: React.FC<MediaPlayerProps> = ({
  sessionId,
  entry,
  kind,
  streamUrl,
  compact = false,
  initialState,
  onMinimizeToBackground,
  onToggleModalFullscreen,
  isModalFullscreen = false,
}) => {
  const window = useHostWindow();
  const document = window.document;
  const { t } = useI18n();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);

  const [playing, setPlaying] = useState(Boolean(initialState?.playing));
  const [currentTime, setCurrentTime] = useState(initialState?.currentTime ?? 0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(initialState?.playbackRate ?? 1);
  const [volume, setVolume] = useState(initialState?.volume ?? defaultPreferences.mediaVolume);
  const [muted, setMuted] = useState(Boolean(initialState?.muted));
  const [loop, setLoop] = useState(Boolean(initialState?.loop));
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [meta, setMeta] = useState<MediaMetadata | null>(initialState?.metadata ?? null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoverTime, setHoverTime] = useState<{ x: number; time: number } | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const appliedInitialRef = useRef(false);

  // Fetch header metadata (cover art, ID3/FLAC/MP4 tags, codec, bitrate)
  useEffect(() => {
    if (initialState?.metadata) {
      setMeta(initialState.metadata);
      return;
    }
    const controller = new AbortController();
    setMeta(null);
    api
      .getMediaMetadata(sessionId, entry.path, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setMeta(res);
      })
      .catch(() => {
        // Ignore metadata errors
      });
    return () => {
      controller.abort();
    };
  }, [sessionId, entry.path, initialState?.metadata]);

  // Closing a preview must release the range request even if a detached
  // media element is still referenced by the browser (e.g. picture-in-picture).
  useEffect(() => {
    const element = mediaRef.current;
    return () => {
      if (!element) return;
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [kind]);

  // Reset initial-apply flag on new source
  useEffect(() => {
    appliedInitialRef.current = false;
    setVideoDims(null);
    setBufferedEnd(0);
  }, [streamUrl]);

  // Apply playbackRate, volume, muted, loop to media element
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    el.playbackRate = playbackRate;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;
  }, [playbackRate, volume, muted, loop]);

  const togglePlay = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, []);

  useEffect(() => {
    if (window === globalThis.window) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== ' ' || event.repeat || event.defaultPrevented) return;
      if (event.target !== document.body) return;
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [window, document, togglePlay]);

  const seekBy = useCallback((delta: number) => {
    const el = mediaRef.current;
    if (!el) return;
    const maxT = Number.isFinite(el.duration) ? el.duration : duration || 0;
    const next = Math.max(0, Math.min(maxT, el.currentTime + delta));
    el.currentTime = next;
    setCurrentTime(next);
  }, [duration]);

  const seekToClientX = useCallback(
    (clientX: number) => {
      const bar = progressRef.current;
      const el = mediaRef.current;
      if (!bar || !el) return;
      const rect = bar.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const maxT = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
      if (maxT > 0) {
        const next = ratio * maxT;
        el.currentTime = next;
        setCurrentTime(next);
      }
    },
    [duration]
  );

  const handleProgressPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    seekToClientX(e.clientX);
    const onMove = (ev: PointerEvent) => seekToClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleSendToBackground = () => {
    if (!onMinimizeToBackground) return;
    const el = mediaRef.current;
    const snapshot: BackgroundMediaState = {
      sessionId,
      entry,
      kind,
      streamUrl,
      metadata: meta,
      currentTime: el ? el.currentTime : currentTime,
      playing: el ? !el.paused : playing,
      playbackRate,
      volume,
      muted,
      loop,
    };
    if (el && !el.paused) {
      el.pause();
    }
    onMinimizeToBackground(snapshot);
  };

  const handleNativePiP = async () => {
    const el = mediaRef.current;
    if (!el || kind !== 'video') return;
    const videoEl = el as HTMLVideoElement & {
      requestPictureInPicture?: () => Promise<unknown>;
    };
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof videoEl.requestPictureInPicture === 'function') {
        await videoEl.requestPictureInPicture();
      }
    } catch {
      // Ignore if unsupported
    }
  };

  const bumpControlsVisibility = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (kind === 'video' && playing) {
      hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), 2600);
    }
  };

  useEffect(() => {
    if (!playing) setControlsVisible(true);
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [playing]);

  const handleLoadedMetadata = () => {
    const el = mediaRef.current;
    if (!el) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
    }
    if (kind === 'video') {
      const v = el as HTMLVideoElement;
      if (v.videoWidth && v.videoHeight) {
        setVideoDims({ w: v.videoWidth, h: v.videoHeight });
      }
    }
    el.playbackRate = playbackRate;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;

    if (!appliedInitialRef.current && initialState) {
      appliedInitialRef.current = true;
      if (typeof initialState.currentTime === 'number' && initialState.currentTime > 0) {
        el.currentTime = initialState.currentTime;
        setCurrentTime(initialState.currentTime);
      }
      if (initialState.playing) {
        void el.play().catch(() => {});
      }
    }
  };

  const handleTimeUpdate = () => {
    const el = mediaRef.current;
    if (!el) return;
    setCurrentTime(el.currentTime);
    if (el.buffered.length > 0) {
      setBufferedEnd(el.buffered.end(el.buffered.length - 1));
    }
  };

  const effectiveDuration = duration || meta?.duration || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;
  const bufferedPct = effectiveDuration > 0 ? Math.min(100, (bufferedEnd / effectiveDuration) * 100) : 0;

  const displayTitle = meta?.title || entry.name.replace(/\.[^.]+$/, '');
  const displaySubtitle = [meta?.artist, meta?.album, meta?.year].filter(Boolean).join(' · ');
  const resolutionW = videoDims?.w || meta?.width;
  const resolutionH = videoDims?.h || meta?.height;

  const techParts = [
    meta?.format || entry.extension.toUpperCase() || null,
    meta?.codec || null,
    resolutionW && resolutionH ? `${resolutionW}×${resolutionH}` : null,
    meta?.sampleRate ? `${(meta.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')} kHz` : null,
    meta?.bitDepth ? `${meta.bitDepth}-bit` : null,
    meta?.bitrate ? `${meta.bitrate} kbps` : null,
    formatBytes(entry.size),
  ].filter(Boolean);

  const renderControlsBar = (darkOverlay: boolean) => (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        darkOverlay
          ? `absolute inset-x-0 bottom-0 z-20 px-4 pt-8 pb-3 bg-gradient-to-t from-black/85 via-black/50 to-transparent text-white transition-opacity duration-200 ${
              controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`
          : 'w-full px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
      }
    >
      {/* Scrub Progress Bar */}
      <div
        ref={progressRef}
        onPointerDown={handleProgressPointerDown}
        onPointerMove={(e) => {
          const bar = progressRef.current;
          if (!bar || effectiveDuration <= 0) return;
          const rect = bar.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          setHoverTime({ x: e.clientX - rect.left, time: ratio * effectiveDuration });
        }}
        onPointerLeave={() => setHoverTime(null)}
        className="relative h-4 flex items-center cursor-pointer group mb-1.5"
      >
        {hoverTime && (
          <div
            style={{ left: `${hoverTime.x}px` }}
            className="absolute -top-6 -translate-x-1/2 px-1.5 py-0.5 rounded bg-slate-900/90 text-white text-[10px] font-mono tabular-nums pointer-events-none whitespace-nowrap"
          >
            {formatMediaTime(hoverTime.time)}
          </div>
        )}
        <div
          className={`relative w-full h-1.5 group-hover:h-2 transition-all rounded-full overflow-hidden ${
            darkOverlay ? 'bg-white/25' : 'bg-slate-200 dark:bg-slate-700'
          }`}
        >
          <div
            className={`absolute inset-y-0 left-0 rounded-full ${
              darkOverlay ? 'bg-white/35' : 'bg-slate-300 dark:bg-slate-600'
            }`}
            style={{ width: `${bufferedPct}%` }}
          />
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-blue-500"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <div
          style={{ left: `${progressPct}%` }}
          className="absolute -translate-x-1/2 w-3 h-3 rounded-full bg-blue-500 border-2 border-white shadow opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
        />
      </div>

      {/* Control Buttons Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={togglePlay}
            title={playing ? t('media.pause') : t('media.play')}
            className={`p-1.5 rounded-md transition-colors ${
              darkOverlay
                ? 'hover:bg-white/15 text-white'
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            }`}
          >
            {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
          </button>

          <button
            type="button"
            onClick={() => seekBy(-10)}
            title={t('media.rewind10')}
            className={`p-1.5 rounded transition-colors ${
              darkOverlay
                ? 'hover:bg-white/15 text-white/90'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            <Rewind className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => seekBy(10)}
            title={t('media.forward10')}
            className={`p-1.5 rounded transition-colors ${
              darkOverlay
                ? 'hover:bg-white/15 text-white/90'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            <FastForward className="w-3.5 h-3.5" />
          </button>

          <span
            className={`text-[11px] font-mono tabular-nums ml-1 whitespace-nowrap ${
              darkOverlay ? 'text-white/90' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {formatMediaTime(currentTime)} / {formatMediaTime(effectiveDuration)}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Volume */}
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title={muted ? t('media.unmute') : t('media.mute')}
            className={`p-1.5 rounded transition-colors ${
              darkOverlay
                ? 'hover:bg-white/15 text-white/90'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {muted || volume === 0 ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          {!compact && (
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                if (v > 0 && muted) setMuted(false);
              }}
              aria-label={t('media.volume')}
              className="w-16 h-1 accent-blue-500 cursor-pointer"
            />
          )}

          {/* Speed selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowSpeedMenu((v) => !v)}
              title={t('media.speed')}
              className={`px-1.5 py-1 rounded text-[11px] font-mono tabular-nums transition-colors ${
                playbackRate !== 1
                  ? 'text-blue-400 font-semibold'
                  : darkOverlay
                    ? 'hover:bg-white/15 text-white/90'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {playbackRate}×
            </button>
            {showSpeedMenu && (
              <div className="absolute bottom-full right-0 mb-1.5 w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 z-30">
                {SPEED_OPTIONS.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => {
                      setPlaybackRate(rate);
                      setShowSpeedMenu(false);
                    }}
                    className={`w-full px-2.5 py-1 text-left text-[11px] font-mono tabular-nums flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 ${
                      playbackRate === rate
                        ? 'text-blue-600 dark:text-blue-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span>{rate}×</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Loop */}
          <button
            type="button"
            onClick={() => setLoop((v) => !v)}
            title={t('media.loop')}
            className={`p-1.5 rounded transition-colors ${
              loop
                ? 'text-blue-500 bg-blue-500/15'
                : darkOverlay
                  ? 'hover:bg-white/15 text-white/80'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          {/* Native PiP for video */}
          {kind === 'video' && !compact && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (
            <button
              type="button"
              onClick={handleNativePiP}
              title={t('media.pip')}
              className={`p-1.5 rounded transition-colors ${
                darkOverlay
                  ? 'hover:bg-white/15 text-white/90'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Background Play handoff */}
          {onMinimizeToBackground && (
            <button
              type="button"
              onClick={handleSendToBackground}
              title={t('media.playInBackground')}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                darkOverlay
                  ? 'bg-white/15 hover:bg-white/25 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Minimize2 className="w-3 h-3" />
              {!compact && <span>{t('media.backgroundPlay')}</span>}
            </button>
          )}

          {/* Media Info Toggle */}
          <button
            type="button"
            onClick={() => setShowInfo((v) => !v)}
            title={t('media.mediaInfo')}
            className={`p-1.5 rounded transition-colors ${
              showInfo
                ? 'text-blue-500 bg-blue-500/15'
                : darkOverlay
                  ? 'hover:bg-white/15 text-white/85'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
          </button>

          {/* Fullscreen button on video stage */}
          {kind === 'video' && onToggleModalFullscreen && !compact && (
            <button
              type="button"
              onClick={onToggleModalFullscreen}
              title={isModalFullscreen ? t('preview.exitFullscreen') : t('preview.fullscreen')}
              className="p-1.5 rounded hover:bg-white/15 text-white/90 transition-colors"
            >
              {isModalFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const renderInfoCard = () =>
    showInfo ? (
      <div
        onClick={(e) => e.stopPropagation()}
        className="absolute top-3 right-3 z-30 w-64 rounded-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-lg p-3 text-xs text-slate-700 dark:text-slate-200 space-y-1.5"
      >
        <div className="font-semibold text-slate-900 dark:text-slate-100 pb-1 border-b border-slate-200 dark:border-slate-800">
          {t('media.mediaInfo')}
        </div>
        {meta?.title && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.title')}</span>
            <span className="truncate text-right" title={meta.title}>{meta.title}</span>
          </div>
        )}
        {meta?.artist && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.artist')}</span>
            <span className="truncate text-right" title={meta.artist}>{meta.artist}</span>
          </div>
        )}
        {meta?.album && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.album')}</span>
            <span className="truncate text-right" title={meta.album}>{meta.album}</span>
          </div>
        )}
        {resolutionW && resolutionH && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.resolution')}</span>
            <span className="font-mono tabular-nums">{resolutionW} × {resolutionH}</span>
          </div>
        )}
        {effectiveDuration > 0 && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.duration')}</span>
            <span className="font-mono tabular-nums">{formatMediaTime(effectiveDuration)}</span>
          </div>
        )}
        {(meta?.format || meta?.codec) && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.codec')}</span>
            <span className="font-mono">{[meta?.format, meta?.codec].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        {meta?.bitrate && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.bitrate')}</span>
            <span className="font-mono tabular-nums">{meta.bitrate} kbps</span>
          </div>
        )}
        {meta?.sampleRate && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">{t('media.sampleRate')}</span>
            <span className="font-mono tabular-nums">
              {meta.sampleRate} Hz{meta.channels ? ` · ${meta.channels}ch` : ''}
            </span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-slate-500 dark:text-slate-400">{t('preview.size')}</span>
          <span className="font-mono tabular-nums">{formatBytes(entry.size)}</span>
        </div>
      </div>
    ) : null;

  if (kind === 'video') {
    return (
      <div
        ref={stageRef}
        onMouseMove={bumpControlsVisibility}
        onClick={togglePlay}
        className="relative flex-1 min-h-0 w-full h-full bg-black flex items-center justify-center overflow-hidden select-none"
      >
        <video
          ref={(el) => {
            mediaRef.current = el;
          }}
          src={streamUrl}
          preload="metadata"
          playsInline
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          onProgress={handleTimeUpdate}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          className="w-full h-full object-contain"
        />

        {/* Subtle Top Metadata Header */}
        <div
          className={`absolute inset-x-0 top-0 z-10 px-4 pt-3 pb-6 bg-gradient-to-b from-black/65 to-transparent pointer-events-none transition-opacity duration-200 ${
            controlsVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="text-xs font-medium text-white/95 truncate">{displayTitle}</div>
          {techParts.length > 0 && (
            <div className="text-[11px] font-mono tabular-nums text-white/70 truncate mt-0.5">
              {techParts.join(' · ')}
            </div>
          )}
        </div>

        {/* Center Play indicator when paused */}
        {!playing && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="w-14 h-14 rounded-full bg-black/55 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white shadow-xl">
              <Play className="w-6 h-6 fill-current ml-0.5" />
            </div>
          </div>
        )}

        {renderInfoCard()}
        {renderControlsBar(true)}
      </div>
    );
  }

  // Audio Player View
  return (
    <div className="relative flex flex-col w-full h-full min-h-0 bg-slate-50 dark:bg-slate-950 select-none">
      <audio
        ref={(el) => {
          mediaRef.current = el;
        }}
        src={streamUrl}
        preload="metadata"
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onProgress={handleTimeUpdate}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />

      {renderInfoCard()}

      <div className={`flex-1 min-h-0 flex items-center justify-center overflow-auto ${compact ? 'p-4' : 'p-8'}`}>
        <div
          className={`w-full ${
            compact ? 'max-w-md flex items-center gap-4' : 'max-w-xl flex flex-col sm:flex-row items-center gap-6'
          }`}
        >
          {/* Album Artwork */}
          <div
            className={`relative shrink-0 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-lg bg-slate-900 flex items-center justify-center ${
              compact ? 'w-20 h-20' : 'w-44 h-44 sm:w-48 sm:h-48'
            }`}
          >
            {meta?.coverDataUrl ? (
              <img
                src={meta.coverDataUrl}
                alt={displayTitle}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-slate-800 via-slate-900 to-blue-950 flex flex-col items-center justify-center text-slate-300">
                {playing ? (
                  <Disc3 className={`${compact ? 'w-9 h-9' : 'w-16 h-16'} text-blue-400 animate-spin`} style={{ animationDuration: '5s' }} />
                ) : (
                  <Music className={`${compact ? 'w-8 h-8' : 'w-14 h-14'} text-slate-400`} />
                )}
              </div>
            )}
          </div>

          {/* Track Details */}
          <div className={`min-w-0 flex-1 ${compact ? 'text-left' : 'text-center sm:text-left'}`}>
            <div className="text-[11px] uppercase tracking-wider font-semibold text-blue-600 dark:text-blue-400">
              {meta?.genre || t('media.audioTrack')}
            </div>
            <h3
              className={`font-semibold text-slate-900 dark:text-slate-100 truncate mt-1 ${
                compact ? 'text-sm' : 'text-lg'
              }`}
              title={displayTitle}
            >
              {displayTitle}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-1">
              {displaySubtitle || entry.name}
            </p>
            {techParts.length > 0 && (
              <div className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-3 truncate">
                {techParts.join(' · ')}
              </div>
            )}
          </div>
        </div>
      </div>

      {renderControlsBar(false)}
    </div>
  );
};
