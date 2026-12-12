import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';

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
