import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  submenu?: ContextMenuItem[];
  onClick?: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [openSubId, setOpenSubId] = useState<string | null>(null);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const estWidth = 224;
  const estHeight = items.length * 32 + 16;
  const clampedX = Math.min(x, Math.max(8, window.innerWidth - estWidth - 8));
  const clampedY = Math.min(y, Math.max(8, window.innerHeight - estHeight - 8));
  const openSubOnLeft = clampedX + estWidth + 210 > window.innerWidth;

  return (
    <div
      ref={menuRef}
      style={{ left: clampedX, top: clampedY }}
      className="fixed z-50 min-w-[216px] py-1.5 rounded-lg bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-slate-700/90 shadow-lg select-none"
    >
      {items.map((item) => {
        const hasSub = Boolean(item.submenu && item.submenu.length > 0);
        const subOpen = hasSub && openSubId === item.id;

        return (
          <div
            key={item.id}
            className="relative"
            onMouseEnter={() => setOpenSubId(hasSub ? item.id : null)}
          >
            {item.dividerBefore && (
              <div className="my-1 border-t border-slate-200/90 dark:border-slate-700/80" />
            )}
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (hasSub) {
                  setOpenSubId((cur) => (cur === item.id ? null : item.id));
                  return;
                }
                onClose();
                item.onClick?.();
              }}
              className={`w-full px-3 py-1.5 flex items-center justify-between gap-4 text-[13px] text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                item.danger
                  ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50'
                  : subOpen
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-800 dark:text-slate-100 hover:bg-blue-600 hover:text-white'
              }`}
            >
              <span className="whitespace-nowrap">{item.label}</span>
              {hasSub ? (
                <ChevronRight size={13} className="opacity-70 shrink-0" />
              ) : (
                item.shortcut && (
                  <span className="text-[11px] font-mono opacity-60 whitespace-nowrap">
                    {item.shortcut}
                  </span>
                )
              )}
            </button>

            {subOpen && item.submenu && (
              <div
                className={`absolute top-0 ${
                  openSubOnLeft ? 'right-full mr-1' : 'left-full ml-1'
                } min-w-[205px] py-1.5 rounded-lg bg-white dark:bg-[#1E222B] border border-slate-200 dark:border-slate-700/90 shadow-xl z-50`}
              >
                {item.submenu.map((sub) => (
                  <div key={sub.id}>
                    {sub.dividerBefore && (
                      <div className="my-1 border-t border-slate-200/90 dark:border-slate-700/80" />
                    )}
                    <button
                      type="button"
                      disabled={sub.disabled}
                      onClick={() => {
                        onClose();
                        sub.onClick?.();
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between gap-3 text-[12.5px] text-left text-slate-800 dark:text-slate-100 hover:bg-blue-600 hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <span className="whitespace-nowrap">{sub.label}</span>
                      {sub.shortcut && (
                        <span className="text-[11px] font-mono opacity-60 whitespace-nowrap">
                          {sub.shortcut}
                        </span>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
