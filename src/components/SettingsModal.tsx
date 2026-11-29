import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileCode2,
  FolderCog,
  Globe,
  Keyboard,
  Lock,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import type {
  DefaultConflictPolicy,
  FileOpenPreferences,
  LocaleCode,
  OpenMode,
  RowDensity,
  ShortcutActionId,
  TerminalPlatform,
  TerminalProfile,
  TerminalStatusResponse,
  ThemeMode,
} from '../shared/types';
import { getOpenModeOptions } from '../utils/format';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTION_ORDER,
  eventToShortcutCombo,
  formatShortcutDisplay,
  getEffectiveShortcuts,
} from '../utils/shortcuts';
import { CustomSelect } from './CustomSelect';

export type SettingsSection =
  | 'general'
  | 'behavior'
  | 'terminal'
  | 'open-with'
  | 'shortcuts'
  | 'advanced';

interface SettingsModalProps {
  preferences: FileOpenPreferences;
  initialSection?: SettingsSection;
  onClose: () => void;
  onChangeLocale: (next: LocaleCode) => void;
  onPreviewTheme?: (theme: ThemeMode) => void;
  onSavePreferences: (prefs: FileOpenPreferences) => Promise<void>;
  onResetDefaults: () => Promise<void>;
  onOpenSafetyStatus: () => void;
}

const CUSTOM_COMMAND_PROFILE_ID = '__custom_command__';

function splitArgTemplateInput(raw: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let has = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else cur += ch;
      has = true;
    } else if (inDouble) {
      if (ch === '"') inDouble = false;
      else cur += ch;
      has = true;
    } else if (ch === "'") {
      inSingle = true;
      has = true;
    } else if (ch === '"') {
      inDouble = true;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) {
        tokens.push(cur);
        cur = '';
        has = false;
      }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) tokens.push(cur);
  return tokens;
}

function formatArgTemplateInput(tokens: string[]): string {
  return tokens
    .map((tok) => (/\s/.test(tok) ? `"${tok.replace(/"/g, '\\"')}"` : tok))
    .join(' ');
}

const ACTION_LABEL_KEY: Record<ShortcutActionId, `settingsModal.action_${ShortcutActionId}`> = {
  quickLook: 'settingsModal.action_quickLook',
  rename: 'settingsModal.action_rename',
  newFolder: 'settingsModal.action_newFolder',
  copy: 'settingsModal.action_copy',
  cut: 'settingsModal.action_cut',
  selectAll: 'settingsModal.action_selectAll',
  delete: 'settingsModal.action_delete',
  toggleHidden: 'settingsModal.action_toggleHidden',
  focusPath: 'settingsModal.action_focusPath',
  focusSearch: 'settingsModal.action_focusSearch',
  newTab: 'settingsModal.action_newTab',
  closeTab: 'settingsModal.action_closeTab',
  toggleSplit: 'settingsModal.action_toggleSplit',
  refresh: 'settingsModal.action_refresh',
  properties: 'settingsModal.action_properties',
  goBack: 'settingsModal.action_goBack',
  goForward: 'settingsModal.action_goForward',
  goUp: 'settingsModal.action_goUp',
  openInTerminal: 'settingsModal.action_openInTerminal',
  openSettings: 'settingsModal.action_openSettings',
};

export function SettingsModal({
  preferences,
  initialSection = 'general',
  onClose,
  onChangeLocale,
  onPreviewTheme,
  onSavePreferences,
  onResetDefaults,
  onOpenSafetyStatus,
}: SettingsModalProps) {
  const { locale, locales, t } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);

  // Draft preference states
  const [theme, setTheme] = useState<ThemeMode>(preferences.theme ?? 'system');
  const [rowDensity, setRowDensity] = useState<RowDensity>(preferences.rowDensity ?? 'comfortable');
  const [defaultViewMode, setDefaultViewMode] = useState<'list' | 'grid'>(
    preferences.defaultViewMode ?? 'list'
  );
  const [defaultShowHidden, setDefaultShowHidden] = useState<boolean>(
    Boolean(preferences.defaultShowHidden)
  );
  const [springLoadedDelayMs, setSpringLoadedDelayMs] = useState<number>(
    typeof preferences.springLoadedDelayMs === 'number' ? preferences.springLoadedDelayMs : 800
  );
  const [defaultConflictPolicy, setDefaultConflictPolicy] = useState<DefaultConflictPolicy>(
    preferences.defaultConflictPolicy ?? 'ask'
  );
  const [showSandboxServer, setShowSandboxServer] = useState<boolean>(
    Boolean(preferences.showSandboxServer)
  );
  const [extMap, setExtMap] = useState<Record<string, OpenMode>>({ ...preferences.extensionMap });
  const [fallbackTextMode, setFallbackTextMode] = useState<'code' | 'editor'>(
    preferences.fallbackTextMode
  );
  const [shortcutOverrides, setShortcutOverrides] = useState<
    Partial<Record<ShortcutActionId, string>>
  >({ ...(preferences.shortcuts || {}) });

  // External Terminal & Data-Driven Profiles state
  const [preferredTerminalId, setPreferredTerminalId] = useState<string>(
    preferences.terminal?.preferredTerminalId || 'auto'
  );
  const [customTerminalCommand, setCustomTerminalCommand] = useState<string>(
    preferences.terminal?.customCommand || ''
  );
  const [customTerminalProfiles, setCustomTerminalProfiles] = useState<TerminalProfile[]>(
    () => (preferences.terminal?.customProfiles || []).map((p) => ({ ...p }))
  );
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatusResponse | null>(null);
  const [detectingTerminals, setDetectingTerminals] = useState(false);
  const [profileEditor, setProfileEditor] = useState<{
    editingId: string | null;
    name: string;
    executable: string;
    sshArgsText: string;
    localArgsText: string;
    strategy: TerminalProfile['strategy'];
    passCwdOnLocal: boolean;
  } | null>(null);

  const [newExt, setNewExt] = useState('');
  const [newMode, setNewMode] = useState<OpenMode>('code');
  const [recordingAction, setRecordingAction] = useState<ShortcutActionId | null>(null);
  const [saving, setSaving] = useState(false);

  const refreshTerminalStatus = useCallback(async () => {
    setDetectingTerminals(true);
    try {
      const status = await api.getTerminalStatus();
      setTerminalStatus(status);
    } catch {
      // Non-fatal
    } finally {
      setDetectingTerminals(false);
    }
  }, []);

  useEffect(() => {
    void refreshTerminalStatus();
  }, [refreshTerminalStatus]);

  const effectiveShortcuts = useMemo(
    () => getEffectiveShortcuts(shortcutOverrides),
    [shortcutOverrides]
  );

  // Detect duplicate shortcut assignments
  const shortcutConflicts = useMemo(() => {
    const byCombo = new Map<string, ShortcutActionId[]>();
    for (const action of SHORTCUT_ACTION_ORDER) {
      const combo = effectiveShortcuts[action].toLowerCase();
      const list = byCombo.get(combo) ?? [];
      list.push(action);
      byCombo.set(combo, list);
    }
    const conflicts = new Map<ShortcutActionId, ShortcutActionId>();
    for (const list of byCombo.values()) {
      if (list.length > 1) {
        for (const a of list) {
          const other = list.find((x) => x !== a);
          if (other) conflicts.set(a, other);
        }
      }
    }
    return conflicts;
  }, [effectiveShortcuts]);

  // Capture keydown while recording a custom shortcut
  useEffect(() => {
    if (!recordingAction) return;
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingAction(null);
        return;
      }
      const combo = eventToShortcutCombo(e);
      if (!combo) return;
      setShortcutOverrides((prev) => {
        const next = { ...prev };
        if (combo === DEFAULT_SHORTCUTS[recordingAction]) {
          delete next[recordingAction];
        } else {
          next[recordingAction] = combo;
        }
        return next;
      });
      setRecordingAction(null);
    };
    window.addEventListener('keydown', onCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', onCaptureKeyDown, true);
  }, [recordingAction]);

  // Close on Escape when not recording a shortcut
  useEffect(() => {
    if (recordingAction) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [recordingAction, onClose]);

  const openModeOptions = useMemo(() => getOpenModeOptions(t), [t]);
  const openModeSelectOptions = useMemo(
    () =>
      openModeOptions.map((o) => ({
        value: o.id,
        label: o.label,
        description: o.description,
      })),
    [openModeOptions]
  );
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

  const handleThemeChange = (next: ThemeMode) => {
    setTheme(next);
    onPreviewTheme?.(next);
  };

  const handleCancel = () => {
    // Revert live theme preview if cancelled
    if (preferences.theme && preferences.theme !== theme) {
      onPreviewTheme?.(preferences.theme);
    } else if (!preferences.theme && theme !== 'system') {
      onPreviewTheme?.('system');
    }
    onClose();
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSavePreferences({
        extensionMap: extMap,
        fallbackTextMode,
        locale,
        theme,
        showSandboxServer,
        rowDensity,
        defaultViewMode,
        defaultShowHidden,
        defaultConflictPolicy,
        springLoadedDelayMs,
        shortcuts: shortcutOverrides,
        terminal: {
          preferredTerminalId,
          customProfiles: customTerminalProfiles,
          customCommand: customTerminalCommand.trim(),
        },
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const currentPlatform: TerminalPlatform = terminalStatus?.platform || 'linux';

  const mergedTerminalEntries = useMemo(() => {
    const detectedById = new Map(
      (terminalStatus?.terminals || []).map((item) => [item.profile.id, item])
    );
    const customIds = new Set(customTerminalProfiles.map((p) => p.id));

    const customItems = customTerminalProfiles
      .filter((p) => p.platforms.includes(currentPlatform))
      .map((profile) => {
        const det = detectedById.get(profile.id);
        return {
          profile,
          available: det?.available ?? false,
          resolvedPath: det?.resolvedPath,
          isSystemDefault: det?.isSystemDefault ?? false,
        };
      });

    const builtinItems = (terminalStatus?.terminals || []).filter(
      (item) => item.profile.builtin && !customIds.has(item.profile.id)
    );

    return [...customItems, ...builtinItems];
  }, [terminalStatus, customTerminalProfiles, currentPlatform]);

  const terminalSelectOptions = useMemo(() => {
    const autoDefaultItem = mergedTerminalEntries.find((item) => item.isSystemDefault);
    const opts: { value: string; label: string; description?: string }[] = [
      {
        value: 'auto',
        label: t('settingsModal.terminalAutoOption'),
        description: autoDefaultItem
          ? t('settingsModal.terminalAutoDetectedHint', { name: autoDefaultItem.profile.name })
          : t('settingsModal.terminalAutoNoneHint'),
      },
      {
        value: CUSTOM_COMMAND_PROFILE_ID,
        label: t('settingsModal.terminalCustomCmdOption'),
        description: customTerminalCommand.trim() || t('settingsModal.terminalCustomCmdPlaceholder'),
      },
    ];

    for (const item of mergedTerminalEntries) {
      const statusText = item.available
        ? item.resolvedPath || t('settingsModal.terminalBadgeDetected')
        : t('settingsModal.terminalBadgeMissing');
      opts.push({
        value: item.profile.id,
        label: `${item.profile.name}${item.available ? '' : ` (${t('settingsModal.terminalBadgeMissing')})`}`,
        description: statusText,
      });
    }
    return opts;
  }, [mergedTerminalEntries, customTerminalCommand, t]);

  const handleSaveProfileEditor = () => {
    if (!profileEditor) return;
    const cleanName = profileEditor.name.trim();
    const cleanExec = profileEditor.executable.trim();
    if (!cleanName || !cleanExec) return;
    const sshTokens = splitArgTemplateInput(profileEditor.sshArgsText);
    const localTokens = splitArgTemplateInput(profileEditor.localArgsText);

    const nextProfile: TerminalProfile = {
      id:
        profileEditor.editingId ||
        `custom-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'term'}-${Date.now().toString(36).slice(-4)}`,
      name: cleanName,
      platforms: [currentPlatform],
      executable: cleanExec,
      strategy: profileEditor.strategy,
      sshArgsTemplate: sshTokens.length > 0 ? sshTokens : ['{sshArgs...}'],
      localArgsTemplate: localTokens,
      passCwdOnLocal: profileEditor.passCwdOnLocal,
      builtin: false,
      priority: 92,
    };

    setCustomTerminalProfiles((prev) => {
      const idx = prev.findIndex((p) => p.id === nextProfile.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = nextProfile;
        return copy;
      }
      return [nextProfile, ...prev];
    });
    setPreferredTerminalId(nextProfile.id);
    setProfileEditor(null);
  };

  const handleDeleteCustomProfile = (id: string) => {
    setCustomTerminalProfiles((prev) => prev.filter((p) => p.id !== id));
    if (preferredTerminalId === id) {
      setPreferredTerminalId('auto');
    }
  };

  const navItems: { id: SettingsSection; label: string; icon: typeof Palette }[] = [
    { id: 'general', label: t('settingsModal.navGeneral'), icon: Palette },
    { id: 'behavior', label: t('settingsModal.navBehavior'), icon: FolderCog },
    { id: 'terminal', label: t('settingsModal.navTerminal'), icon: Terminal },
    { id: 'open-with', label: t('settingsModal.navOpenWith'), icon: FileCode2 },
    { id: 'shortcuts', label: t('settingsModal.navShortcuts'), icon: Keyboard },
    { id: 'advanced', label: t('settingsModal.navAdvanced'), icon: Wrench },
  ];

  const springDelayValue = String(springLoadedDelayMs);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div className="w-full max-w-[820px] h-[80vh] max-h-[680px] rounded-xl bg-white dark:bg-[#181C25] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0 bg-[#FAFBFD] dark:bg-[#141720]">
          <div className="flex items-center gap-2">
            <Settings size={16} className="text-blue-600 dark:text-blue-400" />
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {t('settingsModal.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Left Navigation + Right Content Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Category Sidebar */}
          <nav className="w-[204px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-[#F5F7FA] dark:bg-[#13161E] p-2.5 space-y-1 overflow-y-auto select-none">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setRecordingAction(null);
                    setSection(item.id);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors text-left cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <Icon
                    size={14.5}
                    className={active ? 'text-white shrink-0' : 'text-slate-500 dark:text-slate-400 shrink-0'}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Settings Scroll Area */}
          <div className="flex-1 min-w-0 overflow-y-auto p-6 space-y-5 bg-white dark:bg-[#181C25]">
            {section === 'general' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t('settingsModal.generalHeading')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.generalSubtitle')}
                  </p>
                </div>

                {/* Theme Mode (Light / Dark / System) */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.themeTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.themeDesc')}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 shrink-0">
                    {(
                      [
                        { id: 'light' as ThemeMode, label: t('settingsModal.themeLight'), Icon: Sun },
                        { id: 'dark' as ThemeMode, label: t('settingsModal.themeDark'), Icon: Moon },
                        { id: 'system' as ThemeMode, label: t('settingsModal.themeSystem'), Icon: Monitor },
                      ] as const
                    ).map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => handleThemeChange(id)}
                        className={`h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                          theme === id
                            ? 'bg-white dark:bg-[#242A37] text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <Icon size={12.5} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Interface Language */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Globe size={13.5} className="text-blue-600 dark:text-blue-400" />
                      {t('settingsModal.languageSectionTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.languageSectionDesc')}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 shrink-0">
                    {locales.map((item) => (
                      <button
                        key={item.code}
                        type="button"
                        onClick={() => onChangeLocale(item.code)}
                        className={`h-7 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          locale === item.code
                            ? 'bg-white dark:bg-[#242A37] text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* List Row Density */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.densityTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.densityDesc')}
                    </div>
                  </div>
                  <CustomSelect<RowDensity>
                    value={rowDensity}
                    className="w-44 shrink-0"
                    options={[
                      { value: 'comfortable', label: t('settingsModal.densityComfortable') },
                      { value: 'compact', label: t('settingsModal.densityCompact') },
                    ]}
                    onChange={setRowDensity}
                  />
                </div>

                {/* Default View Mode */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.defaultViewTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.defaultViewDesc')}
                    </div>
                  </div>
                  <CustomSelect<'list' | 'grid'>
                    value={defaultViewMode}
                    className="w-44 shrink-0"
                    options={[
                      { value: 'list', label: t('settingsModal.defaultViewList') },
                      { value: 'grid', label: t('settingsModal.defaultViewGrid') },
                    ]}
                    onChange={setDefaultViewMode}
                  />
                </div>

                {/* Default Show Hidden Files */}
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.defaultHiddenTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.defaultHiddenDesc')}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={defaultShowHidden}
                    onClick={() => setDefaultShowHidden((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      defaultShowHidden ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        defaultShowHidden ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </>
            )}

            {section === 'behavior' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t('settingsModal.behaviorHeading')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.behaviorSubtitle')}
                  </p>
                </div>

                {/* Spring-Loaded Folder Hover Delay */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.springDelayTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.springDelayDesc')}
                    </div>
                  </div>
                  <CustomSelect
                    value={springDelayValue}
                    className="w-48 shrink-0"
                    options={[
                      { value: '0', label: t('settingsModal.springDelayOff') },
                      { value: '500', label: t('settingsModal.springDelayFast') },
                      { value: '800', label: t('settingsModal.springDelayNormal') },
                      { value: '1200', label: t('settingsModal.springDelaySlow') },
                    ]}
                    onChange={(val) => setSpringLoadedDelayMs(Number(val))}
                  />
                </div>

                {/* Default Transfer Conflict Policy */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.conflictPolicyTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.conflictPolicyDesc')}
                    </div>
                  </div>
                  <CustomSelect<DefaultConflictPolicy>
                    value={defaultConflictPolicy}
                    className="w-48 shrink-0"
                    options={[
                      { value: 'ask', label: t('settingsModal.conflictAsk') },
                      { value: 'overwrite', label: t('settingsModal.conflictOverwrite') },
                      { value: 'skip', label: t('settingsModal.conflictSkip') },
                      { value: 'rename', label: t('settingsModal.conflictRename') },
                    ]}
                    onChange={setDefaultConflictPolicy}
                  />
                </div>

                {/* Hard Read-Only Safety Lock Info & Quick Link */}
                <div className="rounded-lg border border-emerald-200/90 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                      <Lock size={13.5} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                      {t('settingsModal.safetyLockSectionTitle')}
                    </div>
                    <div className="text-[11.5px] text-emerald-800/80 dark:text-emerald-300/80 mt-1 leading-relaxed">
                      {t('settingsModal.safetyLockSectionDesc')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSafetyStatus();
                    }}
                    className="h-8 px-3 rounded-md border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-[#171C24] text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {t('settingsModal.openSafetyStatusBtn')}
                  </button>
                </div>
              </>
            )}

            {section === 'terminal' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {t('settingsModal.terminalHeading')}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.terminalSubtitle')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={detectingTerminals}
                    onClick={() => void refreshTerminalStatus()}
                    className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw size={12} className={detectingTerminals ? 'animate-spin' : ''} />
                    {t('settingsModal.terminalRedetectBtn')}
                  </button>
                </div>

                {/* OpenSSH Status Banner */}
                {terminalStatus && (
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 flex items-center gap-2 text-xs ${
                      terminalStatus.sshAvailable
                        ? 'border-emerald-200/90 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200'
                        : 'border-amber-200/90 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {terminalStatus.sshAvailable ? (
                      <CheckCircle2 size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
                    )}
                    <span className="truncate font-mono text-[11.5px]">
                      {terminalStatus.sshAvailable
                        ? t('settingsModal.terminalSshReady', {
                            path: terminalStatus.sshPath || 'ssh',
                          })
                        : t('settingsModal.terminalSshMissing')}
                    </span>
                  </div>
                )}

                {/* Preferred Terminal Selector */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.terminalPreferredTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.terminalPreferredDesc')}
                    </div>
                  </div>
                  <CustomSelect
                    value={preferredTerminalId}
                    className="w-60 shrink-0"
                    menuMinWidth={290}
                    options={terminalSelectOptions}
                    onChange={setPreferredTerminalId}
                  />
                </div>

                {/* Custom Launch Command */}
                <div className="space-y-1.5 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.terminalCustomCmdTitle')}
                    </div>
                    {customTerminalCommand.trim() && preferredTerminalId !== CUSTOM_COMMAND_PROFILE_ID && (
                      <button
                        type="button"
                        onClick={() => setPreferredTerminalId(CUSTOM_COMMAND_PROFILE_ID)}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        {t('settingsModal.terminalCustomCmdOption')}
                      </button>
                    )}
                  </div>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    {t('settingsModal.terminalCustomCmdDesc')}
                  </p>
                  <input
                    value={customTerminalCommand}
                    onChange={(e) => setCustomTerminalCommand(e.target.value)}
                    placeholder={t('settingsModal.terminalCustomCmdPlaceholder')}
                    className="w-full h-8 px-3 rounded-md bg-white dark:bg-[#141821] border border-slate-300/90 dark:border-slate-700/90 text-xs font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    {t('settingsModal.terminalProfilePlaceholders')}
                  </div>
                </div>

                {/* Data-Driven Terminal Profiles Registry */}
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {t('settingsModal.terminalProfilesTitle', {
                          count: mergedTerminalEntries.length,
                        })}
                      </div>
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t('settingsModal.terminalProfilesDesc', { platform: currentPlatform })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setProfileEditor({
                          editingId: null,
                          name: '',
                          executable: '',
                          sshArgsText: '-e {sshArgs...}',
                          localArgsText: '',
                          strategy: 'argv',
                          passCwdOnLocal: true,
                        })
                      }
                      className="h-7 px-2.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus size={12.5} />
                      {t('settingsModal.terminalAddProfileBtn')}
                    </button>
                  </div>

                  {/* Inline Add / Edit Custom Terminal Profile Form */}
                  {profileEditor && (
                    <div className="rounded-lg border border-blue-300/80 dark:border-blue-800/80 bg-blue-50/40 dark:bg-blue-950/20 p-3.5 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {t('settingsModal.terminalProfileName')}
                          </label>
                          <input
                            value={profileEditor.name}
                            onChange={(e) =>
                              setProfileEditor((prev) =>
                                prev ? { ...prev, name: e.target.value } : null
                              )
                            }
                            placeholder="e.g. Rio / Kitty Custom"
                            className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#141821] border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                            {t('settingsModal.terminalProfileExec')}
                          </label>
                          <input
                            value={profileEditor.executable}
                            onChange={(e) =>
                              setProfileEditor((prev) =>
                                prev ? { ...prev, executable: e.target.value } : null
                              )
                            }
                            placeholder="e.g. kitty or /usr/bin/alacritty"
                            className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#141821] border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                          {t('settingsModal.terminalProfileSshArgs')}
                        </label>
                        <input
                          value={profileEditor.sshArgsText}
                          onChange={(e) =>
                            setProfileEditor((prev) =>
                              prev ? { ...prev, sshArgsText: e.target.value } : null
                            )
                          }
                          placeholder="--title {title} -- {sshArgs...}"
                          className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#141821] border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                          {t('settingsModal.terminalProfileLocalArgs')}
                        </label>
                        <input
                          value={profileEditor.localArgsText}
                          onChange={(e) =>
                            setProfileEditor((prev) =>
                              prev ? { ...prev, localArgsText: e.target.value } : null
                            )
                          }
                          placeholder="--working-directory {cwd}"
                          className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#141821] border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setProfileEditor(null)}
                          className="h-7 px-2.5 rounded-md text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {t('common.cancel')}
                        </button>
                        <button
                          type="button"
                          disabled={!profileEditor.name.trim() || !profileEditor.executable.trim()}
                          onClick={handleSaveProfileEditor}
                          className="h-7 px-3 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-medium cursor-pointer"
                        >
                          {t('settingsModal.terminalProfileSaveBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Profiles List */}
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800 max-h-[210px] overflow-y-auto">
                    {mergedTerminalEntries.map(({ profile, available, resolvedPath, isSystemDefault }) => (
                      <div
                        key={profile.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/35"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                              {profile.name}
                            </span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                available
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {available
                                ? t('settingsModal.terminalBadgeDetected')
                                : t('settingsModal.terminalBadgeMissing')}
                            </span>
                            {isSystemDefault && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                                {t('settingsModal.terminalBadgeDefault')}
                              </span>
                            )}
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                              {profile.builtin
                                ? t('settingsModal.terminalBadgeBuiltin')
                                : t('settingsModal.terminalBadgeCustom')}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {resolvedPath || profile.executable}{' '}
                            {formatArgTemplateInput(profile.sshArgsTemplate)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {profile.builtin ? (
                            <button
                              type="button"
                              title={t('settingsModal.terminalProfileCloneBtn')}
                              onClick={() =>
                                setProfileEditor({
                                  editingId: null,
                                  name: `${profile.name} Custom`,
                                  executable: resolvedPath || profile.executable,
                                  sshArgsText: formatArgTemplateInput(profile.sshArgsTemplate),
                                  localArgsText: formatArgTemplateInput(profile.localArgsTemplate),
                                  strategy: profile.strategy,
                                  passCwdOnLocal: profile.passCwdOnLocal !== false,
                                })
                              }
                              className="p-1.5 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                            >
                              <Copy size={13} />
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                title={t('settingsModal.terminalProfileEditBtn')}
                                onClick={() =>
                                  setProfileEditor({
                                    editingId: profile.id,
                                    name: profile.name,
                                    executable: profile.executable,
                                    sshArgsText: formatArgTemplateInput(profile.sshArgsTemplate),
                                    localArgsText: formatArgTemplateInput(profile.localArgsTemplate),
                                    strategy: profile.strategy,
                                    passCwdOnLocal: profile.passCwdOnLocal !== false,
                                  })
                                }
                                className="p-1.5 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                title={t('settingsModal.terminalProfileDeleteBtn')}
                                onClick={() => handleDeleteCustomProfile(profile.id)}
                                className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-[#FAFBFD] dark:bg-[#141720] px-3.5 py-2.5 flex items-start gap-2 text-[11.5px] text-slate-600 dark:text-slate-400">
                    <ShieldCheck size={14} className="text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <span>{t('settingsModal.terminalSecurityNote')}</span>
                  </div>
                </div>
              </>
            )}

            {section === 'open-with' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t('settingsModal.openWithHeading')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.openWithSubtitle')}
                  </p>
                </div>

                {/* Global fallback for text/code files */}
                <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      {t('settingsModal.fallbackTitle')}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.fallbackDesc')}
                    </div>
                  </div>
                  <CustomSelect<'code' | 'editor'>
                    value={fallbackTextMode}
                    className="w-48 shrink-0"
                    options={[
                      { value: 'code', label: t('openModes.codeLabel') },
                      { value: 'editor', label: t('openModes.editorLabel') },
                    ]}
                    onChange={setFallbackTextMode}
                  />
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
                    className="flex-1 h-8 px-3 rounded-md bg-white dark:bg-[#141821] border border-slate-300/90 dark:border-slate-700/90 text-xs font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none"
                  />
                  <CustomSelect<OpenMode>
                    value={newMode}
                    className="w-44 shrink-0"
                    menuMinWidth={220}
                    options={openModeSelectOptions}
                    onChange={setNewMode}
                  />
                  <button
                    type="button"
                    onClick={handleAddRule}
                    disabled={!newExt.trim()}
                    className="h-8 px-3 inline-flex items-center gap-1 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap cursor-pointer shrink-0"
                  >
                    <Plus size={13} />
                    {t('settingsModal.addRuleBtn')}
                  </button>
                </div>

                {/* Extension Rules List */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800 max-h-[290px] overflow-y-auto">
                  {sortedExts.map((ext) => (
                    <div
                      key={ext}
                      className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <span className="font-mono font-medium text-slate-800 dark:text-slate-200 w-24 shrink-0">
                        .{ext}
                      </span>
                      <CustomSelect<OpenMode>
                        value={extMap[ext]}
                        size="sm"
                        className="flex-1"
                        menuMinWidth={220}
                        options={openModeSelectOptions}
                        onChange={(nextMode) =>
                          setExtMap((prev) => ({ ...prev, [ext]: nextMode }))
                        }
                      />
                      <button
                        type="button"
                        onClick={() => handleDeleteRule(ext)}
                        title={t('settingsModal.deleteRuleTooltip')}
                        className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer shrink-0"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {section === 'shortcuts' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {t('settingsModal.shortcutsHeading')}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('settingsModal.shortcutsSubtitle')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRecordingAction(null);
                      setShortcutOverrides({});
                    }}
                    className="h-7 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw size={12} />
                    {t('settingsModal.shortcutResetAll')}
                  </button>
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800">
                  {SHORTCUT_ACTION_ORDER.map((actionId) => {
                    const isRecording = recordingAction === actionId;
                    const currentCombo = effectiveShortcuts[actionId];
                    const isCustom =
                      Boolean(shortcutOverrides[actionId]) &&
                      shortcutOverrides[actionId] !== DEFAULT_SHORTCUTS[actionId];
                    const conflictWith = shortcutConflicts.get(actionId);

                    return (
                      <div
                        key={actionId}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/35"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {t(ACTION_LABEL_KEY[actionId])}
                          </div>
                          {conflictWith && (
                            <div className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1 mt-0.5">
                              <AlertTriangle size={11} className="shrink-0" />
                              <span>
                                {t('settingsModal.shortcutConflictWarning', {
                                  action: t(ACTION_LABEL_KEY[conflictWith]),
                                })}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setRecordingAction((prev) => (prev === actionId ? null : actionId))
                            }
                            title={t('settingsModal.shortcutClickToEdit')}
                            className={`min-w-[112px] h-7 px-2.5 rounded-md border font-mono text-[11.5px] font-medium transition-all cursor-pointer ${
                              isRecording
                                ? 'border-blue-500 ring-2 ring-blue-500/25 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 animate-pulse'
                                : conflictWith
                                  ? 'border-amber-400 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                                  : isCustom
                                    ? 'border-blue-300 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/25 text-blue-700 dark:text-blue-300'
                                    : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#131720] text-slate-700 dark:text-slate-200 hover:border-slate-400 dark:hover:border-slate-600'
                            }`}
                          >
                            {isRecording
                              ? t('settingsModal.shortcutRecording')
                              : formatShortcutDisplay(currentCombo)}
                          </button>

                          <button
                            type="button"
                            disabled={!isCustom}
                            title={t('settingsModal.shortcutResetOne')}
                            onClick={() => {
                              setShortcutOverrides((prev) => {
                                const next = { ...prev };
                                delete next[actionId];
                                return next;
                              });
                            }}
                            className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                          >
                            <RotateCcw size={12.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {section === 'advanced' && (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {t('settingsModal.advancedHeading')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settingsModal.advancedSubtitle')}
                  </p>
                </div>

                {/* Built-in Debug SFTP Server Visibility Toggle */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-[#FAFBFD] dark:bg-[#141720] p-4 space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {t('settingsModal.sandboxToggleTitle')}
                      </div>
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                        {t('settingsModal.sandboxToggleDesc')}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={showSandboxServer}
                      onClick={() => setShowSandboxServer((v) => !v)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer mt-0.5 ${
                        showSandboxServer ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          showSandboxServer ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                    {t('settingsModal.sandboxToggleNote')}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-[#FAFBFD] dark:bg-[#141720] flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={async () => {
              await onResetDefaults();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-md hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw size={12.5} />
            {t('settingsModal.resetDefaultsBtn')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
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
      </div>
    </div>
  );
}
