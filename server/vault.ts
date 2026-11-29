import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ConnectionPayload,
  ConnectionProfile,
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

interface StoredConnection extends Omit<ConnectionProfile, 'hasSavedPassword' | 'hasSavedPassphrase' | 'hasSavedPrivateKey'> {
  encryptedPassword?: string;
  encryptedPassphrase?: string;
  encryptedPrivateKey?: string;
}

const CONFIG_DIR = path.join(os.homedir(), '.config', 'portside-sftp');
const CONNECTIONS_FILE = path.join(CONFIG_DIR, 'connections.json');
const PREFS_FILE = path.join(CONFIG_DIR, 'preferences.json');
const KEY_FILE = path.join(CONFIG_DIR, '.vault.key');

const VALID_OPEN_MODES = new Set<OpenMode>([
  'auto', 'markdown', 'code', 'editor', 'image', 'media', 'pdf', 'archive', 'hex', 'download',
]);

const VALID_THEMES = new Set<ThemeMode>(['light', 'dark', 'system']);
const VALID_DENSITIES = new Set<RowDensity>(['comfortable', 'compact']);
const VALID_CONFLICT_POLICIES = new Set<DefaultConflictPolicy>(['ask', 'overwrite', 'skip', 'rename']);
const VALID_SHORTCUT_IDS = new Set<ShortcutActionId>([
  'quickLook', 'rename', 'newFolder', 'copy', 'cut', 'selectAll', 'delete',
  'toggleHidden', 'focusPath', 'focusSearch', 'newTab', 'closeTab', 'toggleSplit',
  'refresh', 'properties', 'goBack', 'goForward', 'goUp', 'openInTerminal', 'openSettings',
]);
const VALID_TERMINAL_PLATFORMS = new Set<TerminalPlatform>(['linux', 'darwin', 'win32']);
const VALID_TERMINAL_STRATEGIES = new Set<TerminalLaunchStrategy>([
  'argv', 'macos-terminal-app', 'macos-iterm2',
]);

export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  preferredTerminalId: 'auto',
  customProfiles: [],
  customCommand: '',
};

export const DEFAULT_OPEN_PREFERENCES: FileOpenPreferences = {
  extensionMap: {
    md: 'markdown',
    markdown: 'markdown',
    mdx: 'markdown',
    ts: 'code',
    tsx: 'code',
    js: 'code',
    jsx: 'code',
    py: 'code',
    go: 'code',
    rs: 'code',
    sh: 'code',
    json: 'code',
    yaml: 'code',
    yml: 'code',
    conf: 'code',
    env: 'editor',
    txt: 'editor',
    log: 'code',
    svg: 'image',
    png: 'image',
    jpg: 'image',
    pdf: 'pdf',
    mp4: 'media',
    mp3: 'media',
    zip: 'archive',
    jar: 'archive',
    whl: 'archive',
    tar: 'archive',
    tgz: 'archive',
    gz: 'archive',
    bz2: 'archive',
    xz: 'archive',
    '7z': 'archive',
    rar: 'archive',
  },
  fallbackTextMode: 'code',
  theme: 'system',
  showSandboxServer: false,
  rowDensity: 'comfortable',
  defaultViewMode: 'list',
  defaultShowHidden: false,
  defaultConflictPolicy: 'ask',
  springLoadedDelayMs: 800,
  shortcuts: {},
  terminal: {
    preferredTerminalId: 'auto',
    customProfiles: [],
    customCommand: '',
  },
};

let cachedMasterKey: Buffer | null = null;

function ensureConfigDir(): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
}

function getMasterKey(): Buffer {
  if (cachedMasterKey) return cachedMasterKey;

  const envSecret = process.env.PORTSIDE_VAULT_KEY?.trim();
  if (envSecret && envSecret.length >= 8) {
    cachedMasterKey = crypto.scryptSync(envSecret, 'portside-sftp-vault-v1', 32);
    return cachedMasterKey;
  }

  ensureConfigDir();
  if (fs.existsSync(KEY_FILE)) {
    try {
      const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(hex)) {
        cachedMasterKey = Buffer.from(hex, 'hex');
        return cachedMasterKey;
      }
    } catch {
      // Fall through to regenerate
    }
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex'), { mode: 0o600 });
  try {
    fs.chmodSync(KEY_FILE, 0o600);
  } catch {
    // Ignore on filesystems that don't support chmod
  }
  cachedMasterKey = key;
  return cachedMasterKey;
}

export function encryptSecret(plaintext: string): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext?: string): string | undefined {
  if (!ciphertext || !ciphertext.startsWith('v1:')) return undefined;
  const parts = ciphertext.split(':');
  if (parts.length !== 4) return undefined;
  try {
    const key = getMasterKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

function readRawConnections(): StoredConnection[] {
  ensureConfigDir();
  if (!fs.existsSync(CONNECTIONS_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(CONNECTIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRawConnections(list: StoredConnection[]): void {
  ensureConfigDir();
  fs.writeFileSync(CONNECTIONS_FILE, JSON.stringify(list, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONNECTIONS_FILE, 0o600);
  } catch {
    // Ignore
  }
}

function toPublicProfile(item: StoredConnection): ConnectionProfile {
  return {
    id: item.id,
    name: item.name,
    host: item.host,
    port: item.port,
    username: item.username,
    authMethod: item.authMethod,
    identityFile: item.identityFile,
    proxyJump: item.proxyJump,
    initialPath: item.initialPath,
    forwardAgent: item.forwardAgent,
    source: 'saved',
    hasSavedPassword: Boolean(item.encryptedPassword),
    hasSavedPassphrase: Boolean(item.encryptedPassphrase),
    hasSavedPrivateKey: Boolean(item.encryptedPrivateKey),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function listSavedConnections(): ConnectionProfile[] {
  return readRawConnections().map(toPublicProfile);
}

export function getSavedConnectionSecrets(id: string): {
  profile: ConnectionProfile;
  password?: string;
  passphrase?: string;
  privateKey?: string;
} | null {
  const found = readRawConnections().find((c) => c.id === id);
  if (!found) return null;
  return {
    profile: toPublicProfile(found),
    password: decryptSecret(found.encryptedPassword),
    passphrase: decryptSecret(found.encryptedPassphrase),
    privateKey: decryptSecret(found.encryptedPrivateKey),
  };
}

export function saveConnection(payload: ConnectionPayload): ConnectionProfile {
  const list = readRawConnections();
  const now = Date.now();
  const existingIdx = payload.id ? list.findIndex((c) => c.id === payload.id) : -1;
  const existing = existingIdx >= 0 ? list[existingIdx] : undefined;

  const id = existing?.id ?? `conn-${crypto.randomUUID()}`;
  const saveCreds = payload.saveCredentials !== false;

  let encryptedPassword = existing?.encryptedPassword;
  if (payload.clearSavedPassword) {
    encryptedPassword = undefined;
  } else if (saveCreds && payload.password) {
    encryptedPassword = encryptSecret(payload.password);
  }

  let encryptedPassphrase = existing?.encryptedPassphrase;
  if (payload.clearSavedPassphrase) {
    encryptedPassphrase = undefined;
  } else if (saveCreds && payload.passphrase) {
    encryptedPassphrase = encryptSecret(payload.passphrase);
  }

  let encryptedPrivateKey = existing?.encryptedPrivateKey;
  if (saveCreds && payload.privateKey && payload.privateKey.trim().length > 0) {
    encryptedPrivateKey = encryptSecret(payload.privateKey.trim());
  }

  const record: StoredConnection = {
    id,
    name: payload.name.trim() || `${payload.username}@${payload.host}`,
    host: payload.host.trim(),
    port: Number.isInteger(payload.port) && payload.port >= 1 && payload.port <= 65535 ? payload.port : 22,
    username: payload.username.trim(),
    authMethod: payload.authMethod || 'auto',
    identityFile: payload.identityFile?.trim() || undefined,
    proxyJump: payload.proxyJump?.trim() || undefined,
    initialPath: payload.initialPath?.trim() || undefined,
    forwardAgent: Boolean(payload.forwardAgent),
    source: 'saved',
    encryptedPassword,
    encryptedPassphrase,
    encryptedPrivateKey,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.unshift(record);
  }
  writeRawConnections(list);
  return toPublicProfile(record);
}

export function deleteSavedConnection(id: string): boolean {
  const list = readRawConnections();
  const next = list.filter((c) => c.id !== id);
  if (next.length === list.length) return false;
  writeRawConnections(next);
  return true;
}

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
  if (!Number.isFinite(num)) return 800;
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
    return {
      preferredTerminalId: 'auto',
      customProfiles: [],
      customCommand: '',
    };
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

export function getFileOpenPreferences(): FileOpenPreferences {
  ensureConfigDir();
  if (!fs.existsSync(PREFS_FILE)) {
    return {
      ...DEFAULT_OPEN_PREFERENCES,
      extensionMap: { ...DEFAULT_OPEN_PREFERENCES.extensionMap },
      shortcuts: {},
      terminal: { ...DEFAULT_TERMINAL_PREFERENCES, customProfiles: [] },
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) as Partial<FileOpenPreferences>;
    const cleanMap: Record<string, OpenMode> = { ...DEFAULT_OPEN_PREFERENCES.extensionMap };
    if (raw.extensionMap && typeof raw.extensionMap === 'object') {
      for (const [ext, mode] of Object.entries(raw.extensionMap)) {
        const cleanExt = ext.replace(/^\./, '').trim().toLowerCase();
        if (cleanExt && VALID_OPEN_MODES.has(mode as OpenMode)) {
          cleanMap[cleanExt] = mode as OpenMode;
        }
      }
    }
    return {
      extensionMap: cleanMap,
      fallbackTextMode: raw.fallbackTextMode === 'editor' ? 'editor' : 'code',
      locale: raw.locale === 'en' || raw.locale === 'zh-CN' ? raw.locale : undefined,
      theme: raw.theme && VALID_THEMES.has(raw.theme) ? raw.theme : 'system',
      showSandboxServer: Boolean(raw.showSandboxServer),
      rowDensity: raw.rowDensity && VALID_DENSITIES.has(raw.rowDensity) ? raw.rowDensity : 'comfortable',
      defaultViewMode: raw.defaultViewMode === 'grid' ? 'grid' : 'list',
      defaultShowHidden: Boolean(raw.defaultShowHidden),
      defaultConflictPolicy:
        raw.defaultConflictPolicy && VALID_CONFLICT_POLICIES.has(raw.defaultConflictPolicy)
          ? raw.defaultConflictPolicy
          : 'ask',
      springLoadedDelayMs:
        raw.springLoadedDelayMs !== undefined ? sanitizeSpringDelay(raw.springLoadedDelayMs) : 800,
      shortcuts: sanitizeShortcuts(raw.shortcuts),
      terminal: sanitizeTerminalPreferences(raw.terminal),
    };
  } catch {
    return {
      ...DEFAULT_OPEN_PREFERENCES,
      extensionMap: { ...DEFAULT_OPEN_PREFERENCES.extensionMap },
      shortcuts: {},
      terminal: { ...DEFAULT_TERMINAL_PREFERENCES, customProfiles: [] },
    };
  }
}

export function saveFileOpenPreferences(prefs: FileOpenPreferences): FileOpenPreferences {
  ensureConfigDir();
  const cleanMap: Record<string, OpenMode> = {};
  if (prefs.extensionMap && typeof prefs.extensionMap === 'object') {
    for (const [ext, mode] of Object.entries(prefs.extensionMap)) {
      const cleanExt = ext.replace(/^\./, '').trim().toLowerCase();
      if (cleanExt && VALID_OPEN_MODES.has(mode)) {
        cleanMap[cleanExt] = mode;
      }
    }
  }
  const normalized: FileOpenPreferences = {
    extensionMap: cleanMap,
    fallbackTextMode: prefs.fallbackTextMode === 'editor' ? 'editor' : 'code',
    ...(prefs.locale === 'en' || prefs.locale === 'zh-CN' ? { locale: prefs.locale } : {}),
    theme: prefs.theme && VALID_THEMES.has(prefs.theme) ? prefs.theme : 'system',
    showSandboxServer: Boolean(prefs.showSandboxServer),
    rowDensity: prefs.rowDensity && VALID_DENSITIES.has(prefs.rowDensity) ? prefs.rowDensity : 'comfortable',
    defaultViewMode: prefs.defaultViewMode === 'grid' ? 'grid' : 'list',
    defaultShowHidden: Boolean(prefs.defaultShowHidden),
    defaultConflictPolicy:
      prefs.defaultConflictPolicy && VALID_CONFLICT_POLICIES.has(prefs.defaultConflictPolicy)
        ? prefs.defaultConflictPolicy
        : 'ask',
    springLoadedDelayMs:
      prefs.springLoadedDelayMs !== undefined ? sanitizeSpringDelay(prefs.springLoadedDelayMs) : 800,
    shortcuts: sanitizeShortcuts(prefs.shortcuts),
    terminal: sanitizeTerminalPreferences(prefs.terminal),
  };
  fs.writeFileSync(PREFS_FILE, JSON.stringify(normalized, null, 2), { mode: 0o600 });
  return normalized;
}
