import { AlertTriangle, Keyboard, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';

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

export function NamePromptModal({
  title,
  placeholder,
  confirmLabel,
  onCancel,
  onSubmit,
}: {
  title: string;
  placeholder: string;
  confirmLabel: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[380px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4"
      >
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          {title}
        </h3>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onCancel();
          }}
          placeholder={placeholder}
          className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={!value.trim()}
            className="px-4 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 cursor-pointer"
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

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
