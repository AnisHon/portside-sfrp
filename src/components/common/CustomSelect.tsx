import { useHostWindow } from '../common/NativeWindow';
import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

interface CustomSelectProps<T extends string = string> {
  value: T;
  options: CustomSelectOption<T>[];
  onChange: (next: T) => void;
  size?: 'sm' | 'md';
  className?: string;
  menuMinWidth?: number;
  disabled?: boolean;
  ariaLabel?: string;
}

export function CustomSelect<T extends string = string>({
  value,
  options,
  onChange,
  size = 'md',
  className = '',
  menuMinWidth,
  disabled = false,
  ariaLabel,
}: CustomSelectProps<T>) {
  const window = useHostWindow();
  const document = window.document;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUpward: boolean;
  } | null>(null);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => o.value === value) || options[0];

  const updatePosition = () => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const estimatedHeight = Math.min(280, options.length * 36 + 12);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
    const width = Math.max(rect.width, menuMinWidth ?? 0);
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - width - 8));
    setCoords({
      top: openUpward ? rect.top - 4 : rect.bottom + 4,
      left,
      width,
      openUpward,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const currentIdx = options.findIndex((o) => o.value === value);
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
  }, [open, value, options.length]);

  useEffect(() => {
    if (!open) return;

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        buttonRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current?.contains(e.target as Node)) {
        return;
      }
      updatePosition();
    };

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % options.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
      } else if (e.key === 'Enter' && activeIndex >= 0 && options[activeIndex]) {
        e.preventDefault();
        onChange(options[activeIndex].value);
        setOpen(false);
        buttonRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [open, activeIndex, options, onChange]);

  const heightCls = size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-2.5 text-xs';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 rounded-md border transition-colors outline-none select-none cursor-pointer disabled:opacity-50 ${heightCls} ${
          open
            ? 'border-blue-500 ring-2 ring-blue-500/20 bg-white dark:bg-[#141821] text-slate-900 dark:text-slate-100'
            : 'border-slate-300/90 dark:border-slate-700/90 bg-white dark:bg-[#141821] text-slate-800 dark:text-slate-100 hover:border-slate-400 dark:hover:border-slate-600'
        } ${className}`}
      >
        <span className="truncate text-left">{selectedOption?.label ?? ''}</span>
        <ChevronDown
          size={13.5}
          className={`shrink-0 text-slate-400 dark:text-slate-500 transition-transform duration-150 ${
            open ? 'rotate-180 text-blue-500 dark:text-blue-400' : ''
          }`}
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              minWidth: coords.width,
              transform: coords.openUpward ? 'translateY(-100%)' : undefined,
            }}
            className="z-[90] max-h-[270px] overflow-y-auto rounded-lg border border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-[#1B202B] shadow-xl py-1 ring-1 ring-slate-950/5 dark:ring-black/30"
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIndex;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                    buttonRef.current?.focus();
                  }}
                  className={`w-full px-2.5 py-1.5 text-left flex items-start gap-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-200'
                      : isSelected
                        ? 'text-slate-900 dark:text-slate-100'
                        : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="w-3.5 h-4 flex items-center justify-center shrink-0 mt-0.5">
                    {isSelected && (
                      <Check size={13} className="text-blue-600 dark:text-blue-400" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium leading-tight truncate">{opt.label}</div>
                    {opt.description && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5 line-clamp-2">
                        {opt.description}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
