import { SHORTCUT_ACTION_ORDER } from '../src/shared/shortcuts.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DefaultConflictPolicy,
  FileOpenPreferences,
  OpenMode,
  RowDensity,
  ShortcutActionId,
  TerminalLaunchStrategy,
  TerminalPlatform,
  TerminalPreferences,
  TerminalProfile,
  ThemeMode,
} from '../src/shared/types.ts';

import { defaultPreferences as defaults, transferRanges } from '../src/shared/preferences.ts';
import languages from '../src/i18n/languages.json' with { type: 'json' };

const CONFIG_DIR = path.join(os.homedir(), '.config', 'portside-sftp');
const PREFS_FILE = path.join(CONFIG_DIR, 'preferences.json');

const VALID_OPEN_MODES = new Set<OpenMode>([
  'auto', 'markdown', 'code', 'editor', 'image', 'media', 'office', 'pdf', 'archive', 'hex', 'download',
]);

const VALID_THEMES = new Set<ThemeMode>(['light', 'dark', 'system']);
const VALID_DENSITIES = new Set<RowDensity>(['comfortable', 'compact']);
const VALID_CONFLICT_POLICIES = new Set<DefaultConflictPolicy>(['ask', 'overwrite', 'skip', 'rename']);
const VALID_SHORTCUT_IDS = new Set(SHORTCUT_ACTION_ORDER);
const VALID_TERMINAL_PLATFORMS = new Set<TerminalPlatform>(['linux', 'darwin', 'win32']);
const VALID_TERMINAL_STRATEGIES = new Set<TerminalLaunchStrategy>([
  'argv', 'macos-terminal-app', 'macos-iterm2',
]);

function sanitizeShortcuts(
  raw: unknown
): Partial<Record<ShortcutActionId, string>> {
  const clean: Partial<Record<ShortcutActionId, string>> = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_SHORTCUT_IDS.has(key as ShortcutActionId) && typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0 && trimmed.length <= 48) {
        clean[key as ShortcutActionId] = trimmed;
      }
    }
  }
  return clean;
}

function sanitizeSpringDelay(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return defaults.springLoadedDelayMs;
  if (num <= 0) return 0;
  return Math.min(3000, Math.max(250, Math.round(num)));
}

function sanitizeSafeTokenString(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return '';
  return trimmed.slice(0, maxLen);
}

function sanitizeArgTemplateArray(raw: unknown, maxItems = 32): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= maxItems) break;
    if (typeof item !== 'string') continue;
    if (/[\0\r\n]/.test(item)) continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    out.push(trimmed.slice(0, 512));
  }
  return out;
}

function sanitizeTerminalProfile(raw: unknown): TerminalProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeSafeTokenString(obj.id, 64).replace(/[^a-zA-Z0-9._-]/g, '');
  const name = sanitizeSafeTokenString(obj.name, 80);
  const executable = sanitizeSafeTokenString(obj.executable, 512);
  if (!id || !name || !executable) return null;

  const rawPlatforms = Array.isArray(obj.platforms) ? obj.platforms : [];
  const platforms = rawPlatforms.filter(
    (p): p is TerminalPlatform =>
      typeof p === 'string' && VALID_TERMINAL_PLATFORMS.has(p as TerminalPlatform)
  );
  const normalizedPlatforms: TerminalPlatform[] =
    platforms.length > 0 ? Array.from(new Set(platforms)) : ['linux', 'darwin', 'win32'];

  const strategy: TerminalLaunchStrategy =
    typeof obj.strategy === 'string' &&
    VALID_TERMINAL_STRATEGIES.has(obj.strategy as TerminalLaunchStrategy)
      ? (obj.strategy as TerminalLaunchStrategy)
      : 'argv';

  const sshArgsTemplate = sanitizeArgTemplateArray(obj.sshArgsTemplate);
  const localArgsTemplate = sanitizeArgTemplateArray(obj.localArgsTemplate);
  const detectPaths = sanitizeArgTemplateArray(obj.detectPaths, 12);

  return {
    id,
    name,
    platforms: normalizedPlatforms,
    executable,
    ...(detectPaths.length > 0 ? { detectPaths } : {}),
    strategy,
    sshArgsTemplate: sshArgsTemplate.length > 0 ? sshArgsTemplate : ['{sshArgs...}'],
    localArgsTemplate,
    passCwdOnLocal: obj.passCwdOnLocal !== false,
    builtin: false,
  };
}

export function sanitizeTerminalPreferences(raw: unknown): TerminalPreferences {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(defaults.terminal);
  }
  const obj = raw as Record<string, unknown>;
  const preferredRaw = sanitizeSafeTokenString(obj.preferredTerminalId, 64);
  const preferredTerminalId = preferredRaw || 'auto';

  const seenIds = new Set<string>();
  const customProfiles: TerminalProfile[] = [];
  if (Array.isArray(obj.customProfiles)) {
    for (const item of obj.customProfiles) {
      if (customProfiles.length >= 32) break;
      const clean = sanitizeTerminalProfile(item);
      if (clean && !seenIds.has(clean.id)) {
        seenIds.add(clean.id);
        customProfiles.push(clean);
      }
    }
  }

  const customCommand = sanitizeSafeTokenString(obj.customCommand, 1024);

  return {
    preferredTerminalId,
    customProfiles,
    customCommand,
  };
}

function normalize(raw: Partial<FileOpenPreferences>): FileOpenPreferences {
  const extensionMap: Record<string, OpenMode> = Object.create(null);
  const source = raw.extensionMap && typeof raw.extensionMap === 'object' && !Array.isArray(raw.extensionMap)
    ? raw.extensionMap : defaults.extensionMap;
  for (const [ext, mode] of Object.entries(source)) {
    const key = ext.trim().replace(/^\./, '').toLowerCase();
    if (key && VALID_OPEN_MODES.has(mode)) extensionMap[key] = mode;
  }

  function integer(key: keyof typeof transferRanges) {
    const n = raw[key];
    const [min, max] = transferRanges[key];
    return typeof n === 'number' && Number.isFinite(n)
      ? Math.min(max, Math.max(min, Math.round(n))) : defaults[key];
  }
  return {
    transferConcurrency: integer('transferConcurrency'),
    bandwidthKiB: integer('bandwidthKiB'),
    keepaliveSeconds: integer('keepaliveSeconds'),
    reconnectAttempts: integer('reconnectAttempts'),
    serverClockOffset: integer('serverClockOffset'),
    restoreWorkspace: raw.restoreWorkspace !== false,
    automaticUpdates: raw.automaticUpdates === true,
    extensionMap,
    fallbackTextMode: raw.fallbackTextMode === 'editor' ? 'editor' : defaults.fallbackTextMode,
    locale: typeof raw.locale === 'string' && Object.hasOwn(languages, raw.locale) ? raw.locale : undefined,
    theme: raw.theme && VALID_THEMES.has(raw.theme) ? raw.theme : defaults.theme,
    rowDensity: raw.rowDensity && VALID_DENSITIES.has(raw.rowDensity) ? raw.rowDensity : defaults.rowDensity,
    defaultViewMode: raw.defaultViewMode === 'grid' ? 'grid' : defaults.defaultViewMode,
    defaultShowHidden: typeof raw.defaultShowHidden === 'boolean' ? raw.defaultShowHidden : defaults.defaultShowHidden,
    showSandboxServer: typeof raw.showSandboxServer === 'boolean' ? raw.showSandboxServer : defaults.showSandboxServer,
    defaultConflictPolicy: raw.defaultConflictPolicy && VALID_CONFLICT_POLICIES.has(raw.defaultConflictPolicy)
      ? raw.defaultConflictPolicy : defaults.defaultConflictPolicy,
    springLoadedDelayMs: sanitizeSpringDelay(raw.springLoadedDelayMs),
    shortcuts: sanitizeShortcuts(raw.shortcuts),
    terminal: sanitizeTerminalPreferences(raw.terminal),
    startSplit: typeof raw.startSplit === 'boolean' ? raw.startSplit : defaults.startSplit,
    foldersFirst: typeof raw.foldersFirst === 'boolean' ? raw.foldersFirst : defaults.foldersFirst,
    expandTransfers: typeof raw.expandTransfers === 'boolean' ? raw.expandTransfers : defaults.expandTransfers,
    mediaVolume: typeof raw.mediaVolume === 'number' && Number.isFinite(raw.mediaVolume)
      ? Math.max(0, Math.min(1, raw.mediaVolume)) : defaults.mediaVolume,
    downloadDirectory: typeof raw.downloadDirectory === 'string' && path.isAbsolute(raw.downloadDirectory)
      && !raw.downloadDirectory.includes('\0') ? raw.downloadDirectory : '',
    askDownloadLocation: typeof raw.askDownloadLocation === 'boolean' ? raw.askDownloadLocation : defaults.askDownloadLocation,
    revealAfterDownload: typeof raw.revealAfterDownload === 'boolean' ? raw.revealAfterDownload : defaults.revealAfterDownload,
  };
}

export function getFileOpenPreferences(): FileOpenPreferences {
  try {
    return normalize(JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')));
  } catch {
    return structuredClone(defaults);
  }
}

export function saveFileOpenPreferences(prefs: FileOpenPreferences): FileOpenPreferences {
  const normalized = normalize(prefs);
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const temp = path.join(CONFIG_DIR, `.preferences-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(normalized, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, PREFS_FILE);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return normalized;
}
