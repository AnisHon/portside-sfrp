import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  File as FileIconSvg,
  Folder,
  Link2,
  Loader2,
  Lock,
  LockOpen,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { type TranslateFn, useI18n } from '../i18n';
import type {
  SafetyAuditEntry,
  SafetyPrepareRequest,
  SafetyPrepareResponse,
  SafetyStatusResponse,
  WriteOperation,
} from '../shared/types';
import { formatBytes, formatDateTime } from '../utils/format';

function getOperationLabel(op: WriteOperation | 'revoke-all', t: TranslateFn): string {
  switch (op) {
    case 'delete':
      return t('safety.opDelete');
    case 'write':
      return t('safety.opWrite');
    case 'mkdir':
      return t('safety.opMkdir');
    case 'create-file':
      return t('safety.opCreateFile');
    case 'rename':
      return t('safety.opRename');
    case 'chmod':
      return t('safety.opChmod');
    case 'copy':
      return t('safety.opCopy');
    case 'move':
      return t('safety.opMove');
    case 'upload':
      return t('safety.opUpload');
    case 'revoke-all':
      return t('safety.opRevokeAll');
  }
}

interface WriteAuthModalProps {
  request: SafetyPrepareRequest;
  onAuthorized: (token: string) => void;
  onCancel: () => void;
}

export function WriteAuthModal({ request, onAuthorized, onCancel }: WriteAuthModalProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [prepared, setPrepared] = useState<SafetyPrepareResponse | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [extraChecked, setExtraChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const phraseInputRef = useRef<HTMLInputElement>(null);

  const isDelete = request.operation === 'delete';
  const requiresExtraCheck =
    request.operation === 'move' ||
    (request.operation === 'chmod' && Boolean(request.recursive));

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPrepareError(null);
    setSubmitError(null);
    api
      .prepareWriteAuth(request)
      .then((res) => {
        if (!active) return;
        setPrepared(res);
        if (res.requiresDeletePhrase && !res.blocked) {
          setTimeout(() => phraseInputRef.current?.focus(), 40);
        }
      })
      .catch((err) => {
        if (!active) return;
        setPrepareError(err instanceof Error ? err.message : t('safety.prepareFailed'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request, t]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const canAuthorize =
    !loading &&
    !submitting &&
    Boolean(prepared) &&
    !prepared?.blocked &&
    (!prepared?.requiresDeletePhrase || confirmText.trim() === 'DELETE') &&
    (!requiresExtraCheck || extraChecked);

  const handleAuthorize = async () => {
    if (!prepared || !canAuthorize) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const grant = await api.authorizeWrite(
        prepared.prepareId,
        prepared.requiresDeletePhrase ? confirmText.trim() : undefined
      );
      onAuthorized(grant.token);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : t('safety.prepareFailed'));
      setSubmitting(false);
    }
  };

  const hasSymlinkDeleteTarget =
    isDelete && Boolean(prepared?.targets.some((item) => item.kind === 'symlink'));

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="w-full max-w-[540px] max-h-[88vh] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div
          className={`px-5 py-3.5 border-b flex items-start justify-between gap-3 shrink-0 ${
            isDelete
              ? 'bg-red-50/90 dark:bg-red-950/30 border-red-200 dark:border-red-900/60'
              : 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-200/80 dark:border-amber-900/50'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`mt-0.5 p-1.5 rounded-lg shrink-0 ${
                isDelete
                  ? 'bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400'
                  : 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400'
              }`}
            >
              {isDelete ? <ShieldAlert size={18} /> : <Lock size={17} />}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                {isDelete ? t('safety.modalTitleDelete') : t('safety.modalTitleWrite')}
              </h2>
              <p className="text-[11.5px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                {t('safety.modalSubtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-slate-500">
              <Loader2 size={15} className="animate-spin text-blue-600" />
              <span>{t('safety.inspecting')}</span>
            </div>
          ) : prepareError ? (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3.5 text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertOctagon size={16} className="shrink-0 mt-0.5" />
              <span>{prepareError}</span>
            </div>
          ) : prepared ? (
            <>
              {/* Hard Safety Block Banner */}
              {prepared.blocked && (
                <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-3.5 text-red-800 dark:text-red-200 flex items-start gap-2.5">
                  <AlertOctagon size={18} className="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold text-[12.5px]">{t('safety.blockedTitle')}</div>
                    <div className="leading-relaxed">{prepared.blockedReason}</div>
                  </div>
                </div>
              )}

              {/* Metadata Grid */}
              <div className="rounded-lg bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800">
                <div className="px-3.5 py-2 flex items-center justify-between gap-4">
                  <span className="text-slate-500 shrink-0">{t('safety.operationLabel')}</span>
                  <span
                    className={`font-semibold ${
                      isDelete
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {getOperationLabel(prepared.operation, t)}
                  </span>
                </div>

                {prepared.sourceSessionLabel &&
                  prepared.sourceSessionId !== prepared.sessionId && (
                    <div className="px-3.5 py-2 flex items-center justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('safety.sourceSessionLabel')}</span>
                      <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {prepared.sourceSessionLabel}
                      </span>
                    </div>
                  )}

                <div className="px-3.5 py-2 flex items-center justify-between gap-4">
                  <span className="text-slate-500 shrink-0">{t('safety.sessionLabel')}</span>
                  <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                    {prepared.sessionLabel}
                  </span>
                </div>

                {prepared.destinationPath && (
                  <div className="px-3.5 py-2 flex items-start justify-between gap-4">
                    <span className="text-slate-500 shrink-0">{t('safety.destinationLabel')}</span>
                    <span className="font-mono text-[11.5px] text-slate-900 dark:text-slate-100 break-all text-right">
                      {prepared.destinationPath}
                    </span>
                  </div>
                )}

                {prepared.mode && (
                  <div className="px-3.5 py-2 flex items-center justify-between gap-4">
                    <span className="text-slate-500 shrink-0">{t('safety.modeLabel')}</span>
                    <span className="font-mono text-slate-900 dark:text-slate-100">
                      {prepared.mode}
                      {prepared.recursive ? ` (${t('safety.recursiveTag')})` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Exact Canonical Paths List */}
              <div>
                <div className="text-[11.5px] font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  {t('safety.targetsHeader', { count: prepared.targets.length })}
                </div>
                <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12151C] divide-y divide-slate-200/70 dark:divide-slate-800/80">
                  {prepared.targets.map((target, idx) => (
                    <div
                      key={`${target.canonicalPath}-${idx}`}
                      className={`px-3 py-2 flex items-start gap-2.5 ${
                        target.blockedReason ? 'bg-red-50/70 dark:bg-red-950/30' : ''
                      }`}
                    >
                      <span className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400">
                        {target.kind === 'directory' ? (
                          <Folder size={13.5} className="text-amber-500" />
                        ) : target.kind === 'symlink' ? (
                          <Link2 size={13.5} className="text-violet-500" />
                        ) : (
                          <FileIconSvg size={13.5} className="text-slate-400" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[11.5px] text-slate-900 dark:text-slate-100 break-all">
                          {target.canonicalPath}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>
                            {target.kind === 'directory'
                              ? t('safety.kindDirectory')
                              : target.kind === 'symlink'
                                ? t('safety.kindSymlink')
                                : target.kind === 'new'
                                  ? t('safety.kindNew')
                                  : t('safety.kindFile')}
                          </span>
                          {typeof target.size === 'number' && target.kind === 'file' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{formatBytes(target.size)}</span>
                            </>
                          )}
                          {target.symlinkTarget && (
                            <>
                              <span aria-hidden="true">→</span>
                              <span className="font-mono break-all">{target.symlinkTarget}</span>
                            </>
                          )}
                        </div>
                        {target.blockedReason && (
                          <div className="text-[11px] text-red-600 dark:text-red-400 mt-0.5 font-medium">
                            {target.blockedReason}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Upload Files Preview */}
              {prepared.operation === 'upload' && (prepared.uploadCount ?? 0) > 0 && (
                <div className="rounded-lg bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    {t('safety.uploadSummary', {
                      count: prepared.uploadCount ?? 0,
                      bytes: formatBytes(prepared.uploadBytes ?? 0),
                    })}
                  </div>
                  {prepared.uploadNames && prepared.uploadNames.length > 0 && (
                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                      {prepared.uploadNames.map((n, i) => (
                        <div key={`${n}-${i}`} className="truncate">
                          • {n}
                        </div>
                      ))}
                      {(prepared.uploadCount ?? 0) > prepared.uploadNames.length && (
                        <div className="text-slate-400">
                          {t('safety.uploadMoreFiles', {
                            count: (prepared.uploadCount ?? 0) - prepared.uploadNames.length,
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Symlink Safe Delete Reassurance */}
              {hasSymlinkDeleteTarget && !prepared.blocked && (
                <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-3 py-2 text-[11.5px] text-blue-800 dark:text-blue-200 flex items-start gap-2">
                  <ShieldCheck size={15} className="shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
                  <span>{t('safety.symlinkNotice')}</span>
                </div>
              )}

              {/* Mandatory DELETE Phrase Confirmation */}
              {prepared.requiresDeletePhrase && !prepared.blocked && (
                <div className="space-y-1.5 pt-1">
                  <label className="block text-xs font-medium text-red-700 dark:text-red-300">
                    {t('safety.deletePhraseLabel')}
                  </label>
                  <input
                    ref={phraseInputRef}
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canAuthorize) {
                        e.preventDefault();
                        void handleAuthorize();
                      }
                    }}
                    placeholder={t('safety.deletePhrasePlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full h-9 px-3 rounded-md font-mono text-xs bg-white dark:bg-[#12151C] border border-red-300 dark:border-red-800 text-slate-900 dark:text-slate-100 outline-none focus:border-red-500 focus:ring-2 focus:ring-red-500/20"
                  />
                </div>
              )}

              {/* Extra confirmation checkbox for Move or Recursive Chmod */}
              {requiresExtraCheck && !prepared.blocked && (
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={extraChecked}
                    onChange={(e) => setExtraChecked(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <span>
                    {request.operation === 'move'
                      ? t('safety.moveConfirmLabel')
                      : t('safety.chmodRecursiveConfirmLabel')}
                  </span>
                </label>
              )}

              {submitError && (
                <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#141821] flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            {prepared?.blocked || prepareError ? t('common.close') : t('common.cancel')}
          </button>

          {!prepared?.blocked && !prepareError && (
            <button
              type="button"
              disabled={!canAuthorize}
              onClick={() => void handleAuthorize()}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md text-white disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                isDelete
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              {submitting ? (
                <>
                  <Loader2 size={13.5} className="animate-spin" />
                  {t('safety.authorizingBtn')}
                </>
              ) : (
                <>
                  <LockOpen size={13.5} />
                  {isDelete ? t('safety.authorizeDeleteBtn') : t('safety.authorizeAndRun')}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface SafetyStatusModalProps {
  status: SafetyStatusResponse | null;
  onRefresh: () => void;
  onRevokeAll: () => Promise<void>;
  onClose: () => void;
}

export function SafetyStatusModal({
  status,
  onRefresh,
  onRevokeAll,
  onClose,
}: SafetyStatusModalProps) {
  const { t } = useI18n();
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isLocked = status ? status.locked : true;

  const outcomeStyle = (outcome: SafetyAuditEntry['outcome']) => {
    switch (outcome) {
      case 'completed':
        return {
          label: t('safety.outcomeCompleted'),
          cls: 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60',
        };
      case 'authorized':
        return {
          label: t('safety.outcomeAuthorized'),
          cls: 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60',
        };
      case 'blocked':
        return {
          label: t('safety.outcomeBlocked'),
          cls: 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60',
        };
      case 'rejected':
        return {
          label: t('safety.outcomeRejected'),
          cls: 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60',
        };
      case 'revoked':
        return {
          label: t('safety.outcomeRevoked'),
          cls: 'text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700',
        };
    }
  };

  const handleRevoke = async () => {
    setRevoking(true);
    try {
      await onRevokeAll();
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[640px] max-h-[85vh] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <ShieldCheck
              size={17}
              className={isLocked ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'}
            />
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {t('safety.statusTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          {/* Lock State Banner */}
          <div
            className={`rounded-lg border p-4 flex items-start justify-between gap-4 ${
              isLocked
                ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/60'
                : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  isLocked
                    ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-400'
                    : 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400'
                }`}
              >
                {isLocked ? <Lock size={18} /> : <LockOpen size={18} />}
              </div>
              <div>
                <div className="font-semibold text-[13px] text-slate-900 dark:text-slate-100">
                  {isLocked
                    ? t('safety.statusLockedTitle')
                    : t('safety.statusUnlockedTitle', { count: status?.activeGrantCount ?? 0 })}
                </div>
                <p className="text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  {isLocked ? t('safety.statusLockedDesc') : t('safety.statusUnlockedDesc')}
                </p>
              </div>
            </div>
          </div>

          {/* Hard Safeguards Summary */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#12151C] p-3.5 space-y-2">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              {t('safety.guaranteesTitle')}
            </div>
            <ul className="space-y-1.5 text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>{t('safety.guarantee1')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>{t('safety.guarantee2')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>{t('safety.guarantee3')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>{t('safety.guarantee4')}</span>
              </li>
            </ul>
          </div>

          {/* Active Grants + Panic Lock */}
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="font-medium text-slate-800 dark:text-slate-200">
                {t('safety.activeGrantsTitle')}
              </div>
              <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                {status && status.activeOperations.length > 0
                  ? status.activeOperations
                      .map((g) => `${getOperationLabel(g.operation, t)} (${g.sessionLabel})`)
                      .join(' · ')
                  : t('safety.noActiveGrants')}
              </div>
            </div>
            <button
              type="button"
              disabled={revoking}
              onClick={() => void handleRevoke()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Lock size={13} />
              {revoking ? t('safety.revokingBtn') : t('safety.revokeAllBtn')}
            </button>
          </div>

          {/* Audit Log */}
          <div>
            <div className="font-medium text-slate-800 dark:text-slate-200 mb-2">
              {t('safety.auditTitle')}
            </div>
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-800 bg-white dark:bg-[#12151C]">
              {!status || status.recentAudit.length === 0 ? (
                <div className="p-4 text-center text-slate-400">{t('safety.noAuditEntries')}</div>
              ) : (
                status.recentAudit.map((entry) => {
                  const badge = outcomeStyle(entry.outcome);
                  return (
                    <div key={entry.id} className="px-3.5 py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10.5px] font-medium shrink-0 ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {getOperationLabel(entry.operation, t)}
                          </span>
                          <span className="text-slate-400 truncate">· {entry.sessionLabel}</span>
                        </div>
                        <span className="font-mono tabular-nums text-[10.5px] text-slate-400 shrink-0">
                          {formatDateTime(entry.timestamp)}
                        </span>
                      </div>
                      {entry.paths.length > 0 && (
                        <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-all">
                          {entry.paths.slice(0, 3).join(', ')}
                          {entry.paths.length > 3 ? ` (+${entry.paths.length - 3})` : ''}
                        </div>
                      )}
                      {entry.detail && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {entry.detail}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
