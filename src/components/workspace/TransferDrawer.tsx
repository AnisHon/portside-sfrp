import { NativeWindow } from '../common/NativeWindow';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ConflictAction, SearchJob, TransferJob } from '../../shared/types';
import { formatBytes, formatDateTime, formatEta, formatSpeed } from '../../utils/format';

interface TransferDrawerProps {
  jobs: TransferJob[];
  searchJobs: SearchJob[];
  expanded: boolean;
  onToggleExpand: () => void;
  onCancel: (id: string) => void;
  onPause: (id: string, paused: boolean) => void;
  onRetry: (id: string) => void;
  onCancelSearch: (id: string) => void;
  onClearCompleted: () => void;
  onResolveConflict: (id: string, action: ConflictAction, applyToAll: boolean) => void;
}

type ActivityItem =
  | { type: 'transfer'; createdAt: number; job: TransferJob }
  | { type: 'search'; createdAt: number; job: SearchJob };

export function TransferDrawer({
  jobs,
  searchJobs,
  expanded,
  onToggleExpand,
  onCancel,
  onPause,
  onRetry,
  onCancelSearch,
  onClearCompleted,
  onResolveConflict,
}: TransferDrawerProps) {
  const { t } = useI18n();
  const [applyToAllMap, setApplyToAllMap] = useState<Record<string, boolean>>({});

  const activeTransferCount = jobs.filter(
    (j) => j.status === 'running' || j.status === 'queued' || j.status === 'paused' || j.status === 'interrupted' || j.status === 'conflict'
  ).length;
  const temporaryBytes = jobs.reduce((sum, job) => sum + (job.temporaryBytes ?? 0), 0);
  const activeSearchCount = searchJobs.filter((s) => s.status === 'running').length;
  const activeCount = activeTransferCount + activeSearchCount;
  const totalCount = jobs.length + searchJobs.length;
  const conflictJobs = jobs.filter((j) => j.status === 'conflict' && j.conflict);

  const hasClearable =
    jobs.some((j) => j.status === 'completed' || j.status === 'cancelled' || j.status === 'failed') ||
    searchJobs.some((s) => s.status !== 'running');

  const mergedItems = useMemo<ActivityItem[]>(() => {
    const items: ActivityItem[] = [
      ...jobs.map((job) => ({ type: 'transfer' as const, createdAt: job.createdAt, job })),
      ...searchJobs.map((job) => ({ type: 'search' as const, createdAt: job.createdAt, job })),
    ];
    items.sort((a, b) => b.createdAt - a.createdAt);
    return items;
  }, [jobs, searchJobs]);

  if (totalCount === 0) return null;

  const renderKindIcon = (kind: TransferJob['kind']) => {
    switch (kind) {
      case 'upload':
        return <ArrowUpFromLine size={13.5} className="text-blue-600 dark:text-blue-400 shrink-0" />;
      case 'download':
        return <ArrowDownToLine size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0" />;
      default:
        return <ArrowLeftRight size={13.5} className="text-indigo-600 dark:text-indigo-400 shrink-0" />;
    }
  };

  const renderStatusLabel = (job: TransferJob) => {
    switch (job.status) {
      case 'paused':
        return t('transferDrawer.paused');
      case 'interrupted':
        return t('transferDrawer.interrupted');
      case 'queued':
        return t('transferDrawer.statusQueued');
      case 'running':
        return t('transferDrawer.statusRunning');
      case 'conflict':
        return t('transferDrawer.statusConflict');
      case 'completed':
        return job.skipped ? t('transferDrawer.skipped', { count: job.skipped }) : t('transferDrawer.statusCompleted');
      case 'cancelled':
        return t('transferDrawer.statusCancelled');
      case 'failed':
        return job.error || t('transferDrawer.statusFailed');
    }
  };

  const renderSearchStatusLabel = (job: SearchJob) => {
    switch (job.status) {
      case 'running':
        return t('transferDrawer.searchStatusRunning');
      case 'completed':
        return t('transferDrawer.statusCompleted');
      case 'cancelled':
        return t('transferDrawer.statusCancelled');
      case 'failed':
        return job.error || t('transferDrawer.searchStatusFailed');
    }
  };

  return (
    <>
      {/* Focused Conflict Modal for Immediate User Action */}
      {conflictJobs.length > 0 && (() => {
        const job = conflictJobs[0];
        const c = job.conflict!;
        const applyAll = !c.directories && Boolean(applyToAllMap[job.id]);
        return (
          <NativeWindow
            key={job.id}
            kind="conflict"
            title={t('transferDrawer.conflictTitle')}
            onDismiss={() => onResolveConflict(job.id, 'skip', false)}
          >
            <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4">
              <div className="w-full max-w-[460px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
                <div className="px-5 py-3.5 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200/80 dark:border-amber-900/60 flex items-center gap-2.5">
                  <AlertTriangle size={18} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t('transferDrawer.conflictTitle')}
                  </h3>
                </div>
                <div className="p-5 space-y-4 text-xs">
                  <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                    {t(c.directories ? (c.canReplace ? 'transferDrawer.replaceFolder' : 'transferDrawer.mergeFolder') : 'transferDrawer.conflictBody', { name: c.fileName })}
                  </p>

                  <div className="rounded-lg bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 p-3 space-y-1.5 font-mono tabular-nums text-[11.5px]">
                    <div className="flex justify-between">
                      <span className="text-slate-500">{t('transferDrawer.sourceSize')}</span>
                      <span className="text-slate-900 dark:text-slate-100">{formatBytes(c.sourceSize)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">{t('transferDrawer.targetSize')}</span>
                      <span className="text-slate-900 dark:text-slate-100">{formatBytes(c.targetSize)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">{t('transferDrawer.targetModified')}</span>
                      <span className="text-slate-900 dark:text-slate-100">{formatDateTime(c.targetMtime)}</span>
                    </div>
                  </div>

                  {!c.directories && <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyAll}
                      onChange={(e) =>
                        setApplyToAllMap((prev) => ({ ...prev, [job.id]: e.target.checked }))
                      }
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    {t('transferDrawer.applyToAll')}
                  </label>}

                  <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onResolveConflict(job.id, 'skip', applyAll)}
                      className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium cursor-pointer"
                    >
                      {t('transferDrawer.skipBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveConflict(job.id, 'rename', applyAll)}
                      className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium cursor-pointer"
                    >
                      {t('transferDrawer.keepBothBtn')}
                    </button>
                    {c.directories && (
                      <button type="button" className="px-3 py-2 rounded-md bg-blue-600 text-white"
                        onClick={() => onResolveConflict(job.id, 'merge', false)}>
                        {t('transferDrawer.mergeBtn')}
                      </button>
                    )}
                    {(!c.directories || c.canReplace) && (
                      <button
                        type="button"
                        onClick={() => onResolveConflict(job.id, 'overwrite', applyAll)}
                        className="px-4 py-2 rounded-md bg-blue-600 text-white hover:bg-blue-700 font-medium cursor-pointer"
                      >
                        {t(c.directories ? 'transferDrawer.replaceBtn' : 'transferDrawer.overwriteBtn')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </NativeWindow>
        );
      })()}

      {/* Docked Activity Queue Drawer (Transfers + Recursive Searches) */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-[#F8F9FB] dark:bg-[#13161D] shrink-0 select-none">
        <div
          onClick={onToggleExpand}
          className="h-9 px-3.5 flex items-center justify-between cursor-pointer hover:bg-slate-200/50 dark:hover:bg-slate-800/50 transition-colors"
        >
          <div className="flex items-center gap-2.5 text-xs">
            <span className="font-medium text-slate-800 dark:text-slate-100">{t('transferDrawer.queueTitle')}</span>
            <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums flex items-center gap-1.5">
              {activeCount > 0 && <Loader2 size={12} className="animate-spin text-blue-600 dark:text-blue-400" />}
              {activeCount > 0
                ? t('transferDrawer.activeCount', { count: activeCount })
                : t('transferDrawer.allDone')}{' '}
              · {t('transferDrawer.totalCount', { count: totalCount })}
              {temporaryBytes > 0 && <span>· {t('transferDrawer.tempUsage', { size: formatBytes(temporaryBytes) })}</span>}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {hasClearable && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearCompleted();
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Trash2 size={11.5} />
                {t('transferDrawer.clearCompleted')}
              </button>
            )}
            <span className="text-slate-500">
              {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </span>
          </div>
        </div>

        {expanded && (
          <div className="max-h-56 overflow-y-auto border-t border-slate-200/80 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-800/80 bg-white dark:bg-[#161A22]">
            {mergedItems.map((item) => {
              if (item.type === 'search') {
                const job = item.job;
                const isRunning = job.status === 'running';
                return (
                  <div key={job.id} className="px-3.5 py-2.5 flex items-center gap-3 text-xs">
                    {isRunning ? (
                      <Loader2 size={13.5} className="text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
                    ) : (
                      <Search size={13.5} className="text-violet-600 dark:text-violet-400 shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {t('transferDrawer.searchKindLabel', { query: job.query })}
                          {isRunning && job.currentDir && (
                            <span className="ml-2 font-normal font-mono text-[11px] text-slate-500">
                              {job.currentDir}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                          <span className="truncate max-w-[180px]" title={`${job.sessionLabel}: ${job.basePath}`}>
                            {job.sessionLabel} · {job.basePath}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {t('transferDrawer.searchStats', {
                              dirs: job.dirsScanned,
                              files: job.filesScanned,
                              matches: job.matchesFound,
                            })}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          {isRunning ? (
                            <div className="h-full w-2/5 bg-blue-600 rounded-full animate-pulse" />
                          ) : (
                            <div
                              style={{ width: '100%' }}
                              className={`h-full ${
                                job.status === 'failed'
                                  ? 'bg-red-500'
                                  : job.status === 'cancelled'
                                    ? 'bg-slate-400'
                                    : 'bg-emerald-500'
                              }`}
                            />
                          )}
                        </div>
                        <span title={renderSearchStatusLabel(job)} className="text-[11px] font-mono tabular-nums text-slate-500 w-24 text-right truncate">
                          {renderSearchStatusLabel(job)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {job.status === 'completed' && (
                        <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" />
                      )}
                      {job.status === 'failed' && <XCircle size={15} className="text-red-500" />}
                      {isRunning && (
                        <button
                          type="button"
                          onClick={() => onCancelSearch(job.id)}
                          title={t('transferDrawer.cancelSearchTooltip')}
                          className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/50 text-slate-500 hover:text-red-600 cursor-pointer"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              const job = item.job;
              const pct =
                job.status === 'completed'
                  ? 100
                  : job.totalBytes > 0
                    ? Math.min(99, Math.round((job.bytesTransferred / job.totalBytes) * 100))
                    : job.totalFiles > 0
                      ? Math.round((job.filesCompleted / job.totalFiles) * 100)
                      : 0;

              return (
                <div key={job.id} className="px-3.5 py-2.5 flex items-center gap-3 text-xs">
                  {renderKindIcon(job.kind)}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {job.label}
                        {job.backups?.map(file => (
                          <div className="text-xs break-all whitespace-normal select-text" key={file}>{t('transferDrawer.backup', { file })}</div>
                        ))}
                        {job.currentFile && job.currentFile !== job.label && job.status === 'running' && (
                          <span className="ml-2 font-normal font-mono text-[11px] text-slate-500">
                            {job.currentFile}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        <span>
                          {job.sourceLabel} → {job.targetLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {job.totalBytes > 0
                            ? `${formatBytes(job.bytesTransferred)} / ${formatBytes(job.totalBytes)}`
                            : t('transferDrawer.filesProgress', {
                                done: job.filesCompleted,
                                total: job.totalFiles,
                              })}
                        </span>
                        {job.status === 'running' && job.speedBps > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatSpeed(job.speedBps)}</span>
                          </>
                        )}
                        {job.status === 'running' && job.etaSeconds !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{t('transferDrawer.etaRemaining', { eta: formatEta(job.etaSeconds) })}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full transition-[width] duration-150 ${
                            job.status === 'failed'
                              ? 'bg-red-500'
                              : job.status === 'cancelled'
                                ? 'bg-slate-400'
                                : job.status === 'completed'
                                  ? 'bg-emerald-500'
                                  : job.status === 'conflict'
                                    ? 'bg-amber-500'
                                    : 'bg-blue-600'
                          }`}
                        />
                      </div>
                      <span title={renderStatusLabel(job)} className="text-[11px] font-mono tabular-nums text-slate-500 w-24 text-right truncate">
                        {job.status === 'running' ? `${pct}%` : renderStatusLabel(job)}
                      </span>
                    </div>
                    <div className="flex gap-3 flex-wrap text-[11px] text-slate-500">
                      {!!job.temporaryBytes && <span>{t('transferDrawer.tempUsage', { size: formatBytes(job.temporaryBytes) })}</span>}
                      {!!job.verifiedFiles && <span>{t('transferDrawer.verifiedFiles', { count: job.verifiedFiles })}</span>}
                      {!!job.resumedBytes && <span>{t('transferDrawer.resumedBytes', { size: formatBytes(job.resumedBytes) })}</span>}
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    {job.status === 'completed' && (
                      <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" />
                    )}
                    {job.status === 'failed' && (
                      <>
                        <XCircle size={15} className="text-red-500" />
                        {job.kind !== 'download' && !job.retryExpired && <button
                          type="button"
                          onClick={() => onRetry(job.id)}
                          title={t('transferDrawer.retryTooltip')}
                          className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          <RotateCcw size={13.5} />
                        </button>}
                      </>
                    )}
                    {(job.status === 'running' || job.status === 'paused') && (
                      <button type="button" className="rounded p-1 hover:bg-slate-200 dark:hover:bg-slate-700"
                        onClick={() => onPause(job.id, job.status === 'running')}
                        title={t(job.status === 'paused' ? 'transferDrawer.resumeTask' : 'transferDrawer.pauseTask')}>
                        {job.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}
                      </button>
                    )}
                    {(job.status === 'cancelled' || job.status === 'interrupted') && job.kind !== 'download' && !job.retryExpired && (
                      <button
                        type="button"
                        onClick={() => onRetry(job.id)}
                        title={t(job.status === 'interrupted' ? 'transferDrawer.recoverTask' : 'transferDrawer.restartTooltip')}
                        className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      >
                        <RotateCcw size={13.5} />
                      </button>
                    )}
                    {(job.status === 'running' || job.status === 'paused' || job.status === 'interrupted' || job.status === 'queued' || job.status === 'conflict') && (
                      <button
                        type="button"
                        onClick={() => onCancel(job.id)}
                        title={t('transferDrawer.cancelTooltip')}
                        className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/50 text-slate-500 hover:text-red-600 cursor-pointer"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
