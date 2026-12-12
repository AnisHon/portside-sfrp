import React, { useEffect, useRef, useState } from 'react';
import {
  Disc3,
  FastForward,
  Maximize2,
  Music,
  Pause,
  Play,
  Rewind,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import type { BackgroundMediaState } from '../../shared/types';
import { formatMediaTime } from './MediaPlayer';

interface BackgroundMediaDockProps {
  media: BackgroundMediaState;
  onRestore: (snapshot: BackgroundMediaState) => void;
  onClose: () => void;
}

const SPEED_CYCLE = [1, 1.25, 1.5, 2, 0.5, 0.75];

export const BackgroundMediaDock: React.FC<BackgroundMediaDockProps> = ({
  media,
  onRestore,
  onClose,
}) => {
  const { t } = useI18n();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(media.playing);
  const [currentTime, setCurrentTime] = useState(media.currentTime);
  const [duration, setDuration] = useState(media.metadata?.duration ?? 0);
  const [playbackRate, setPlaybackRate] = useState(media.playbackRate);
  const [volume, setVolume] = useState(media.volume);
  const [muted, setMuted] = useState(media.muted);
  const [loop] = useState(media.loop);
  const initializedRef = useRef(false);

  useEffect(() => {
    initializedRef.current = false;
    setPlaying(media.playing);
    setCurrentTime(media.currentTime);
    setPlaybackRate(media.playbackRate);
    setVolume(media.volume);
    setMuted(media.muted);
    setDuration(media.metadata?.duration ?? 0);
  }, [media.streamUrl, media.sessionId, media.entry.path]);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    el.playbackRate = playbackRate;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;
  }, [playbackRate, volume, muted, loop]);

  const handleLoadedMetadata = () => {
    const el = mediaRef.current;
    if (!el) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
    }
    el.playbackRate = playbackRate;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;
    if (!initializedRef.current) {
      initializedRef.current = true;
      if (media.currentTime > 0) {
        el.currentTime = media.currentTime;
      }
      if (media.playing) {
        void el.play().catch(() => {});
      }
    }
  };

  const togglePlay = () => {
    const el = mediaRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const seekBy = (delta: number) => {
    const el = mediaRef.current;
    if (!el) return;
    const maxT = Number.isFinite(el.duration) ? el.duration : duration;
    const next = Math.max(0, Math.min(maxT, el.currentTime + delta));
    el.currentTime = next;
    setCurrentTime(next);
  };

  const handleScrub = (e: React.PointerEvent) => {
    const bar = progressRef.current;
    const el = mediaRef.current;
    if (!bar || !el || duration <= 0) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    el.currentTime = ratio * duration;
    setCurrentTime(ratio * duration);
  };

  const cycleSpeed = () => {
    const idx = SPEED_CYCLE.indexOf(playbackRate);
    const next = SPEED_CYCLE[(idx + 1) % SPEED_CYCLE.length];
    setPlaybackRate(next);
  };

  const handleRestore = () => {
    const el = mediaRef.current;
    const snapshot: BackgroundMediaState = {
      ...media,
      currentTime: el ? el.currentTime : currentTime,
      playing: el ? !el.paused : playing,
      playbackRate,
      volume,
      muted,
      loop,
    };
    if (el && !el.paused) el.pause();
    onRestore(snapshot);
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const displayTitle = media.metadata?.title || media.entry.name.replace(/\.[^.]+$/, '');
  const displayArtist = media.metadata?.artist || media.entry.name;

  return (
    <div className="fixed bottom-11 right-4 z-40 w-[332px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-2xl overflow-hidden select-none">
      {/* Video Mini Stage */}
      {media.kind === 'video' ? (
        <div className="relative w-full aspect-video bg-black group">
          <video
            ref={(el) => {
              mediaRef.current = el;
            }}
            src={media.streamUrl}
            preload="metadata"
            playsInline
            onClick={togglePlay}
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={() => {
              if (mediaRef.current) setCurrentTime(mediaRef.current.currentTime);
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            className="w-full h-full object-contain cursor-pointer"
          />
          <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={handleRestore}
              title={t('media.restorePreview')}
              className="p-1.5 rounded-md bg-black/65 hover:bg-black/85 text-white"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              title={t('common.close')}
              className="p-1.5 rounded-md bg-black/65 hover:bg-black/85 text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <audio
          ref={(el) => {
            mediaRef.current = el;
          }}
          src={media.streamUrl}
          preload="metadata"
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={() => {
            if (mediaRef.current) setCurrentTime(mediaRef.current.currentTime);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
      )}

      {/* Scrub bar */}
      <div
        ref={progressRef}
        onPointerDown={handleScrub}
        className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 cursor-pointer relative group"
      >
        <div
          className="h-full bg-blue-500 transition-[width] duration-100"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Controls & Track Info */}
      <div className="px-3 py-2 flex items-center gap-2.5">
        {media.kind === 'audio' && (
          <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center">
            {media.metadata?.coverDataUrl ? (
              <img src={media.metadata.coverDataUrl} alt={displayTitle} className="w-full h-full object-cover" />
            ) : playing ? (
              <Disc3 className="w-4 h-4 text-blue-400 animate-spin" style={{ animationDuration: '5s' }} />
            ) : (
              <Music className="w-4 h-4 text-slate-400" />
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate" title={displayTitle}>
            {displayTitle}
          </div>
          <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
            {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
            {media.kind === 'audio' && displayArtist !== displayTitle ? ` · ${displayArtist}` : ''}
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => seekBy(-10)}
            title={t('media.rewind10')}
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Rewind className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            title={playing ? t('media.pause') : t('media.play')}
            className="p-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white"
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          </button>
          <button
            type="button"
            onClick={() => seekBy(10)}
            title={t('media.forward10')}
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FastForward className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={cycleSpeed}
            title={t('media.speed')}
            className="px-1 py-0.5 rounded text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {playbackRate}×
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title={muted ? t('media.unmute') : t('media.mute')}
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleRestore}
            title={t('media.restorePreview')}
            className="p-1 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title={t('common.close')}
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
