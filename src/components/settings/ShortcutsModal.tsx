import { Keyboard, X } from 'lucide-react';
import { useEffect } from 'react';
import { useI18n } from '../../i18n';

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows: [string, string][] = [
    ['Space', t('shortcutsModal.space')],
    ['↑ / ↓ (Shift)', t('shortcutsModal.arrows')],
    ['Enter', t('shortcutsModal.enter')],
    ['F2', t('shortcutsModal.f2')],
    ['Cmd / Ctrl + Shift + N', t('shortcutsModal.newFolder')],
    ['Cmd / Ctrl + C / X / V', t('shortcutsModal.clipboard')],
    ['Cmd / Ctrl + A', t('shortcutsModal.selectAll')],
    ['Delete / Cmd+Backspace', t('shortcutsModal.delete')],
    ['Cmd / Ctrl + Shift + .', t('shortcutsModal.hidden')],
    ['Cmd / Ctrl + L', t('shortcutsModal.focusPath')],
    ['Cmd / Ctrl + F', t('shortcutsModal.focusSearch')],
    ['Cmd / Ctrl + T / W', t('shortcutsModal.tabs')],
    ['F3', t('shortcutsModal.split')],
    ['Alt + ↑ / ← / →', t('shortcutsModal.history')],
    ['Shift / Cmd + Click', t('shortcutsModal.multiSelect')],
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[490px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-blue-600 dark:text-blue-400" />
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {t('shortcutsModal.title')}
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
        <div className="p-4 divide-y divide-slate-100 dark:divide-slate-800/80 max-h-[70vh] overflow-y-auto">
          {rows.map(([keys, desc]) => (
            <div key={keys} className="py-2 flex items-center justify-between gap-4 text-xs">
              <span className="text-slate-700 dark:text-slate-300">{desc}</span>
              <kbd className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0">
                {keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
