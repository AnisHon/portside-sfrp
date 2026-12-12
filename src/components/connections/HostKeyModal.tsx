import { AlertTriangle, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import type { HostKeyChallenge } from '../../shared/types';

interface HostKeyModalProps {
  challenge: HostKeyChallenge;
  busy: boolean;
  onResolve: (accept: boolean, saveToKnownHosts: boolean, replaceExisting: boolean) => void;
}

export function HostKeyModal({ challenge, busy, onResolve }: HostKeyModalProps) {
  const { t } = useI18n();
  const isMismatch = challenge.status === 'mismatch';
  const [saveToKnownHosts, setSaveToKnownHosts] = useState(true);
  const [confirmMismatch, setConfirmMismatch] = useState(false);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="w-full max-w-[500px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div
          className={`px-5 py-4 border-b flex items-center gap-3 ${
            isMismatch
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70'
              : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200/80 dark:border-amber-900/50'
          }`}
        >
          {isMismatch ? (
            <ShieldAlert size={22} className="text-red-600 dark:text-red-400 shrink-0" />
          ) : (
            <ShieldCheck size={22} className="text-amber-600 dark:text-amber-400 shrink-0" />
          )}
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {isMismatch ? t('hostKeyModal.mismatchTitle') : t('hostKeyModal.unknownTitle')}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {isMismatch ? t('hostKeyModal.mismatchDesc') : t('hostKeyModal.unknownDesc')}
            </p>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-lg bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 text-xs">
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">{t('hostKeyModal.targetHost')}</span>
              <span className="font-mono text-slate-900 dark:text-slate-100 text-right">
                {challenge.host}:{challenge.port}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">{t('hostKeyModal.algorithm')}</span>
              <span className="font-mono text-slate-900 dark:text-slate-100 text-right">
                {challenge.algorithm}
              </span>
            </div>
            <div className="pt-1 border-t border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400 mb-1">{t('hostKeyModal.currentFingerprint')}</div>
              <div className="font-mono text-[11.5px] break-all text-slate-900 dark:text-slate-100 bg-white dark:bg-[#191D26] px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700">
                {challenge.fingerprint}
              </div>
            </div>
            {isMismatch && challenge.previousFingerprint && (
              <div className="pt-1">
                <div className="text-red-600 dark:text-red-400 mb-1">{t('hostKeyModal.previousFingerprint')}</div>
                <div className="font-mono text-[11.5px] break-all text-red-700 dark:text-red-300 bg-red-50/70 dark:bg-red-950/40 px-2.5 py-1.5 rounded border border-red-200 dark:border-red-900">
                  {challenge.previousFingerprint}
                </div>
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={saveToKnownHosts}
              onChange={(e) => setSaveToKnownHosts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            {isMismatch ? t('hostKeyModal.replaceKnownHosts') : t('hostKeyModal.saveKnownHosts')}
          </label>

          {isMismatch && (
            <label className="flex items-start gap-2 text-xs text-red-700 dark:text-red-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmMismatch}
                onChange={(e) => setConfirmMismatch(e.target.checked)}
                className="mt-0.5 rounded border-red-400 text-red-600 focus:ring-red-500"
              />
              <span>
                <AlertTriangle size={12} className="inline mr-1 -mt-0.5" />
                {t('hostKeyModal.confirmMismatch')}
              </span>
            </label>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onResolve(false, false, false)}
              className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {t('hostKeyModal.rejectBtn')}
            </button>
            <button
              type="button"
              disabled={busy || (isMismatch && !confirmMismatch)}
              onClick={() => onResolve(true, saveToKnownHosts, isMismatch)}
              className={`px-4 py-2 text-xs font-medium rounded-md text-white cursor-pointer disabled:opacity-45 ${
                isMismatch
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              {busy
                ? t('hostKeyModal.verifyingBtn')
                : isMismatch
                  ? t('hostKeyModal.replaceAndConnectBtn')
                  : t('hostKeyModal.trustAndContinueBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
