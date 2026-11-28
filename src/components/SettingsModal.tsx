import { Check, Copy, Globe, Package, Plus, RotateCcw, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n';
import type { FileOpenPreferences, LocaleCode, OpenMode } from '../shared/types';
import { getOpenModeOptions } from '../utils/format';

interface SettingsModalProps {
  preferences: FileOpenPreferences;
  initialTab?: 'open-with' | 'packaging';
  onClose: () => void;
  onChangeLocale: (next: LocaleCode) => void;
  onSavePreferences: (prefs: FileOpenPreferences) => Promise<void>;
  onResetDefaults: () => Promise<void>;
}

export function SettingsModal({
  preferences,
  initialTab = 'open-with',
  onClose,
  onChangeLocale,
  onSavePreferences,
  onResetDefaults,
}: SettingsModalProps) {
  const { locale, locales, t } = useI18n();
  const [tab, setTab] = useState<'open-with' | 'packaging'>(initialTab);
  const [extMap, setExtMap] = useState<Record<string, OpenMode>>({ ...preferences.extensionMap });
  const [fallbackTextMode, setFallbackTextMode] = useState<'code' | 'editor'>(
    preferences.fallbackTextMode
  );
  const [newExt, setNewExt] = useState('');
  const [newMode, setNewMode] = useState<OpenMode>('code');
  const [saving, setSaving] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const openModeOptions = getOpenModeOptions(t);
  const sortedExts = Object.keys(extMap).sort();

  const handleAddRule = () => {
    const clean = newExt.replace(/^\./, '').trim().toLowerCase();
    if (!clean) return;
    setExtMap((prev) => ({ ...prev, [clean]: newMode }));
    setNewExt('');
  };

  const handleDeleteRule = (ext: string) => {
    setExtMap((prev) => {
      const next = { ...prev };
      delete next[ext];
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSavePreferences({ extensionMap: extMap, fallbackTextMode, locale });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const copyCommand = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedCmd(id);
    setTimeout(() => setCopiedCmd(null), 1600);
  };

  const buildCommands = [
    {
      id: 'deps',
      title: t('settingsModal.pkgDepsTitle'),
      cmd: 'npm install -D electron electron-builder',
      note: t('settingsModal.pkgDepsNote'),
    },
    {
      id: 'linux',
      title: t('settingsModal.pkgLinuxTitle'),
      cmd: 'npm run pack:linux',
      note: t('settingsModal.pkgLinuxNote'),
    },
    {
      id: 'mac',
      title: t('settingsModal.pkgMacTitle'),
      cmd: 'npm run pack:mac',
      note: t('settingsModal.pkgMacNote'),
    },
    {
      id: 'win',
      title: t('settingsModal.pkgWinTitle'),
      cmd: 'npm run pack:win',
      note: t('settingsModal.pkgWinNote'),
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[660px] max-h-[84vh] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            {tab === 'open-with' ? (
              <SlidersHorizontal size={16} className="text-blue-600 dark:text-blue-400" />
            ) : (
              <Package size={16} className="text-blue-600 dark:text-blue-400" />
            )}
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {t('settingsModal.title')}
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

        {/* Segmented Tabs */}
        <div className="px-5 pt-3 shrink-0">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
            <button
              type="button"
              onClick={() => setTab('open-with')}
              className={`h-8 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                tab === 'open-with'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t('settingsModal.tabOpenWith')}
            </button>
            <button
              type="button"
              onClick={() => setTab('packaging')}
              className={`h-8 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                tab === 'packaging'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t('settingsModal.tabPackaging')}
            </button>
          </div>
        </div>

        {tab === 'open-with' ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Interface Language Selector */}
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="text-xs font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Globe size={13.5} className="text-blue-600 dark:text-blue-400" />
                    {t('settingsModal.languageSectionTitle')}
                  </div>
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.languageSectionDesc')}
                  </div>
                </div>
                <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 shrink-0">
                  {locales.map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => onChangeLocale(item.code)}
                      className={`h-7 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        locale === item.code
                          ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Global fallback for text/code files */}
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                    {t('settingsModal.fallbackTitle')}
                  </div>
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.fallbackDesc')}
                  </div>
                </div>
                <select
                  value={fallbackTextMode}
                  onChange={(e) => setFallbackTextMode(e.target.value as 'code' | 'editor')}
                  className="h-8 px-2.5 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500 cursor-pointer shrink-0"
                >
                  <option value="code">{t('openModes.codeLabel')}</option>
                  <option value="editor">{t('openModes.editorLabel')}</option>
                </select>
              </div>

              {/* Add new extension rule */}
              <div className="flex items-center gap-2">
                <input
                  value={newExt}
                  onChange={(e) => setNewExt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddRule();
                    }
                  }}
                  placeholder={t('settingsModal.extPlaceholder')}
                  className="flex-1 h-8 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
                />
                <select
                  value={newMode}
                  onChange={(e) => setNewMode(e.target.value as OpenMode)}
                  className="h-8 px-2.5 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500 cursor-pointer"
                >
                  {openModeOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAddRule}
                  disabled={!newExt.trim()}
                  className="h-8 px-3 inline-flex items-center gap-1 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap cursor-pointer"
                >
                  <Plus size={13} />
                  {t('settingsModal.addRuleBtn')}
                </button>
              </div>

              {/* Extension Rules List */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800 max-h-[260px] overflow-y-auto">
                {sortedExts.map((ext) => (
                  <div
                    key={ext}
                    className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <span className="font-mono font-medium text-slate-800 dark:text-slate-200 w-28">
                      .{ext}
                    </span>
                    <select
                      value={extMap[ext]}
                      onChange={(e) =>
                        setExtMap((prev) => ({ ...prev, [ext]: e.target.value as OpenMode }))
                      }
                      className="flex-1 h-7 px-2 rounded bg-white dark:bg-[#12151C] border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500 cursor-pointer"
                    >
                      {openModeOptions.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleDeleteRule(ext)}
                      title={t('settingsModal.deleteRuleTooltip')}
                      className="p-1 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={async () => {
                  await onResetDefaults();
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCcw size={12.5} />
                {t('settingsModal.resetDefaultsBtn')}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="px-4 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? t('common.saving') : t('settingsModal.saveSettingsBtn')}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 space-y-3.5">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('settingsModal.packagingIntro')}
            </p>

            {buildCommands.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-[#FAFBFD] dark:bg-[#12151C] p-3.5 space-y-2"
              >
                <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                  {item.title}
                </div>
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-slate-900 text-slate-100 font-mono text-[12px]">
                  <code className="overflow-x-auto">{item.cmd}</code>
                  <button
                    type="button"
                    onClick={() => copyCommand(item.id, item.cmd)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-300 hover:text-white shrink-0 cursor-pointer"
                  >
                    {copiedCmd === item.id ? (
                      <>
                        <Check size={12} className="text-emerald-400" />
                        {t('common.copied')}
                      </>
                    ) : (
                      <>
                        <Copy size={12} />
                        {t('common.copy')}
                      </>
                    )}
                  </button>
                </div>
                <div className="text-[11.5px] text-slate-500 dark:text-slate-400">{item.note}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
