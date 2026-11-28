import {
  Columns2,
  Globe,
  HardDrive,
  Keyboard,
  Lock,
  LockOpen,
  Moon,
  Plus,
  Server,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { LocaleCode, SafetyStatusResponse, SessionInfo } from '../shared/types';
import { getBaseName } from '../utils/format';

export interface WorkspaceTab {
  id: string;
  sessionId: string;
  path: string;
  history: string[];
  historyIndex: number;
  viewMode: 'list' | 'grid';
  showHidden: boolean;
  sortField: 'name' | 'size' | 'mtime' | 'kind' | 'permissions';
  sortDirection: 'asc' | 'desc';
  searchQuery: string;
}

interface TabBarProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  sessionsMap: Map<string, SessionInfo>;
  splitEnabled: boolean;
  darkMode: boolean;
  safetyStatus: SafetyStatusResponse | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onToggleSplit: () => void;
  onToggleTheme: () => void;
  onChangeLocale: (next: LocaleCode) => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
  onOpenSafetyStatus: () => void;
}

export function TabBar({
  tabs,
  activeTabId,
  sessionsMap,
  splitEnabled,
  darkMode,
  safetyStatus,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onToggleSplit,
  onToggleTheme,
  onChangeLocale,
  onOpenShortcuts,
  onOpenSettings,
  onOpenSafetyStatus,
}: TabBarProps) {
  const { locale, locales, t } = useI18n();
  const currentLocaleMeta = locales.find((l) => l.code === locale) || locales[0];
  const nextLocaleMeta = locales[(locales.findIndex((l) => l.code === locale) + 1) % locales.length] || locales[0];

  return (
    <div className="h-11 bg-[#EAECEF] dark:bg-[#11141A] border-b border-slate-200 dark:border-slate-800/90 flex items-center px-2 gap-1.5 select-none shrink-0">
      {/* Scrollable Tabs */}
      <div className="flex-1 flex items-center gap-1 overflow-x-auto min-w-0 py-1">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const sess = sessionsMap.get(tab.sessionId);
          const isRemote = sess?.type === 'sftp';
          const folderTitle = getBaseName(tab.path);
          const hostPrefix = isRemote ? sess.label : t('app.localShort');

          return (
            <div
              key={tab.id}
              onClick={() => onSelectTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              className={`group flex items-center gap-2 h-8 px-2.5 rounded-md max-w-[210px] min-w-[126px] text-[12.5px] transition-colors cursor-pointer shrink-0 ${
                isActive
                  ? 'bg-white dark:bg-[#1B1F28] text-slate-900 dark:text-slate-100 font-medium shadow-[0_1px_2px_rgba(15,23,42,0.06)] border border-slate-200/90 dark:border-slate-700/80'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800/60 border border-transparent'
              }`}
            >
              {isRemote ? (
                <Server size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <HardDrive size={13} className="text-slate-500 dark:text-slate-400 shrink-0" />
              )}
              <span className="truncate flex-1">
                {hostPrefix} · {folderTitle}
              </span>
              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title={t('tabBar.closeTab')}
                  className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewTab}
          title={t('tabBar.newTab')}
          className="h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          <Plus size={15} />
        </button>
      </div>

      {/* Right Workspace Actions */}
      <div className="flex items-center gap-1 shrink-0 pl-2 border-l border-slate-300/70 dark:border-slate-800">
        <button
          type="button"
          onClick={onOpenSafetyStatus}
          title={t('safety.badgeTooltip')}
          className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            safetyStatus && !safetyStatus.locked
              ? 'bg-amber-100/90 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
              : 'bg-white/80 dark:bg-[#1B1F28] border-emerald-300/80 dark:border-emerald-900/70 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/30'
          }`}
        >
          {safetyStatus && !safetyStatus.locked ? (
            <>
              <LockOpen size={13} />
              <span>{t('safety.unlockedBadge', { count: safetyStatus.activeGrantCount })}</span>
            </>
          ) : (
            <>
              <Lock size={13} />
              <span>{t('safety.lockedBadge')}</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleSplit}
          title={t('tabBar.splitTooltip')}
          className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            splitEnabled
              ? 'bg-blue-600 text-white'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800'
          }`}
        >
          <Columns2 size={14} />
          {t('tabBar.split')}
        </button>

        <button
          type="button"
          onClick={() => onChangeLocale(nextLocaleMeta.code)}
          title={`${t('tabBar.languageTooltip')} (${nextLocaleMeta.label})`}
          className="inline-flex items-center gap-1 h-8 px-2 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Globe size={13.5} />
          <span>{currentLocaleMeta.shortLabel}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={t('tabBar.settingsTooltip')}
          className="h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          <SlidersHorizontal size={14.5} />
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          title={t('tabBar.shortcutsTooltip')}
          className="h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          <Keyboard size={15} />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={darkMode ? t('tabBar.themeToLight') : t('tabBar.themeToDark')}
          className="h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
        >
          {darkMode ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </div>
  );
}
