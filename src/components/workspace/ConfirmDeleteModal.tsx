import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../../i18n';

export function ConfirmDeleteModal({
  names,
  busy,
  onCancel,
  onConfirm,
}: {
  names: string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-[410px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
        <div className="flex items-start gap-3">
          <AlertTriangle size={20} className="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              {names.length === 1
                ? t('dialogs.deleteTitleSingle', { name: names[0] })
                : t('dialogs.deleteTitleMulti', { count: names.length })}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {t('dialogs.deleteWarning')}
            </p>
          </div>
        </div>
        {names.length > 1 && (
          <div className="max-h-28 overflow-y-auto rounded-md bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs font-mono text-slate-700 dark:text-slate-300 space-y-0.5">
            {names.map((n) => (
              <div key={n} className="truncate">
                {n}
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="px-4 py-1.5 text-xs font-medium rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
          >
            {busy ? t('dialogs.deletingBtn') : t('dialogs.confirmDeleteBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}
