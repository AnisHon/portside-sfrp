import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DetectedTerminalInfo,
  OpenTerminalResponse,
  TerminalPlatform,
  TerminalPreferences,
  TerminalProfile,
  TerminalStatusResponse,
} from '../src/shared/types.ts';
import type { SessionTerminalTarget } from './sessionManager.ts';
import { posixShellQuote } from './sessionManager.ts';

export const CUSTOM_COMMAND_PROFILE_ID = '__custom_command__';

export interface TerminalLaunchRequest {
  target: SessionTerminalTarget;
  targetPath: string;
}

export interface ResolvedSpawnSpec {
  executable: string;
  args: string[];
  cwd?: string;
  profile: TerminalProfile;
  usedFallback: boolean;
  willPromptPassword: boolean;
  commandPreview: string;
}

export interface TerminalLauncherEnv {
  platform: TerminalPlatform;
  env: NodeJS.ProcessEnv;
  fileExists: (candidate: string) => boolean;
  isExecutable: (candidate: string) => boolean;
  readText: (candidate: string) => string;
  realpath: (candidate: string) => string | null;
}

export interface TerminalLauncher {
  readonly platform: TerminalPlatform;
  getAllProfiles(prefs?: TerminalPreferences): TerminalProfile[];
  detectTerminals(prefs?: TerminalPreferences): TerminalStatusResponse;
  buildLaunchSpec(
    req: TerminalLaunchRequest,
    prefs?: TerminalPreferences,
    overrideTerminalId?: string
  ): ResolvedSpawnSpec;
  launch(
    req: TerminalLaunchRequest,
    prefs?: TerminalPreferences,
    overrideTerminalId?: string
  ): Promise<OpenTerminalResponse>;
}

/**
 * Data-driven registry of built-in terminal emulators across Linux, macOS, and Windows.
 * Adding or modifying a terminal emulator requires only a structured data entry—no
 * hardcoded switch branches. Users can extend this list directly from Preferences.
 */
export const BUILTIN_TERMINAL_PRESETS: readonly TerminalProfile[] = [
  // ---- macOS native & popular macOS terminals ----
  {
    id: 'macos-terminal',
    name: 'Terminal.app (macOS)',
    platforms: ['darwin'],
    executable: '/System/Applications/Utilities/Terminal.app',
    detectPaths: [
      '/System/Applications/Utilities/Terminal.app',
      '/Applications/Utilities/Terminal.app',
    ],
    strategy: 'macos-terminal-app',
    sshArgsTemplate: ['{sshCommand}'],
    localArgsTemplate: ['cd -- {cwdPosix} && clear'],
    passCwdOnLocal: false,
    builtin: true,
    priority: 95,
  },
  {
    id: 'iterm2',
    name: 'iTerm2',
    platforms: ['darwin'],
    executable: '/Applications/iTerm.app',
    detectPaths: ['/Applications/iTerm.app', '~/Applications/iTerm.app'],
    strategy: 'macos-iterm2',
    sshArgsTemplate: ['{sshCommand}'],
    localArgsTemplate: ['cd -- {cwdPosix} && clear'],
    passCwdOnLocal: false,
    builtin: true,
    priority: 90,
  },

  // ---- Cross-platform modern terminals ----
  {
    id: 'kitty',
    name: 'kitty',
    platforms: ['linux', 'darwin'],
    executable: 'kitty',
    detectPaths: [
      '/Applications/kitty.app/Contents/MacOS/kitty',
      '/opt/homebrew/bin/kitty',
      '/usr/local/bin/kitty',
    ],
    strategy: 'argv',
    sshArgsTemplate: ['--title', '{title}', '--', '{sshArgs...}'],
    localArgsTemplate: ['--title', '{title}', '--directory', '{cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 88,
  },
  {
    id: 'konsole',
    name: 'KDE Konsole',
    platforms: ['linux'],
    executable: 'konsole',
    strategy: 'argv',
    sshArgsTemplate: ['--new-tab', '-p', 'tabtitle={title}', '-e', '{sshArgs...}'],
    localArgsTemplate: ['--new-tab', '--workdir', '{cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 86,
  },
  {
    id: 'gnome-terminal',
    name: 'GNOME Terminal',
    platforms: ['linux'],
    executable: 'gnome-terminal',
    strategy: 'argv',
    sshArgsTemplate: ['--title={title}', '--', '{sshArgs...}'],
    localArgsTemplate: ['--working-directory={cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 85,
  },
  {
    id: 'ghostty',
    name: 'Ghostty',
    platforms: ['linux', 'darwin'],
    executable: 'ghostty',
    detectPaths: [
      '/Applications/Ghostty.app/Contents/MacOS/ghostty',
      '/opt/homebrew/bin/ghostty',
    ],
    strategy: 'argv',
    sshArgsTemplate: ['-e', '{sshArgs...}'],
    localArgsTemplate: ['--working-directory={cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 82,
  },
  {
    id: 'wezterm',
    name: 'WezTerm',
    platforms: ['linux', 'darwin', 'win32'],
    executable: 'wezterm',
    detectPaths: [
      '/Applications/WezTerm.app/Contents/MacOS/wezterm',
      '/opt/homebrew/bin/wezterm',
      'C:\\Program Files\\WezTerm\\wezterm.exe',
    ],
    strategy: 'argv',
    sshArgsTemplate: ['start', '--', '{sshArgs...}'],
    localArgsTemplate: ['start', '--cwd', '{cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 80,
  },
  {
    id: 'alacritty',
    name: 'Alacritty',
    platforms: ['linux', 'darwin', 'win32'],
    executable: 'alacritty',
    detectPaths: [
      '/Applications/Alacritty.app/Contents/MacOS/alacritty',
      '/opt/homebrew/bin/alacritty',
      'C:\\Program Files\\Alacritty\\alacritty.exe',
    ],
    strategy: 'argv',
    sshArgsTemplate: ['--title', '{title}', '-e', '{sshArgs...}'],
    localArgsTemplate: ['--title', '{title}', '--working-directory', '{cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 78,
  },
  {
    id: 'xfce4-terminal',
    name: 'XFCE Terminal',
    platforms: ['linux'],
    executable: 'xfce4-terminal',
    strategy: 'argv',
    sshArgsTemplate: ['--title={title}', '-x', '{sshArgs...}'],
    localArgsTemplate: ['--working-directory={cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 72,
  },
  {
    id: 'foot',
    name: 'foot',
    platforms: ['linux'],
    executable: 'foot',
    strategy: 'argv',
    sshArgsTemplate: ['-T', '{title}', '{sshArgs...}'],
    localArgsTemplate: ['-T', '{title}', '-D', '{cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 70,
  },
  {
    id: 'tilix',
    name: 'Tilix',
    platforms: ['linux'],
    executable: 'tilix',
    strategy: 'argv',
    sshArgsTemplate: ['-e', '{sshCommand}'],
    localArgsTemplate: ['--working-directory={cwd}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 68,
  },
  {
    id: 'xterm',
    name: 'xterm',
    platforms: ['linux'],
    executable: 'xterm',
    strategy: 'argv',
    sshArgsTemplate: ['-T', '{title}', '-e', '{sshArgs...}'],
    localArgsTemplate: ['-T', '{title}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 50,
  },
  {
    id: 'xdg-terminal-exec',
    name: 'System Default (xdg-terminal-exec)',
    platforms: ['linux'],
    executable: 'xdg-terminal-exec',
    strategy: 'argv',
    sshArgsTemplate: ['-e', '{sshArgs...}'],
    localArgsTemplate: [],
    passCwdOnLocal: true,
    builtin: true,
    priority: 41,
  },

  {
    id: 'x-terminal-emulator',
    name: 'System Default (x-terminal-emulator)',
    platforms: ['linux'],
    executable: 'x-terminal-emulator',
    strategy: 'argv',
    sshArgsTemplate: ['-e', '{sshArgs...}'],
    localArgsTemplate: [],
    passCwdOnLocal: true,
    builtin: true,
    priority: 40,
  },

  // ---- Windows native terminals ----
  {
    id: 'windows-terminal',
    name: 'Windows Terminal',
    platforms: ['win32'],
    executable: 'wt.exe',
    strategy: 'argv',
    sshArgsTemplate: ['new-tab', '--title', '{title}', '--', '{sshArgs...}'],
    localArgsTemplate: ['new-tab', '--title', '{title}', '-d', '{cwd}'],
    passCwdOnLocal: false,
    builtin: true,
    priority: 95,
  },
  {
    id: 'pwsh',
    name: 'PowerShell 7 (pwsh)',
    platforms: ['win32'],
    executable: 'pwsh.exe',
    detectPaths: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
    strategy: 'argv',
    sshArgsTemplate: ['-NoExit', '-Command', '{sshCommandPs}'],
    localArgsTemplate: ['-NoExit', '-Command', 'Set-Location -LiteralPath {cwdPs}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 88,
  },
  {
    id: 'powershell',
    name: 'Windows PowerShell',
    platforms: ['win32'],
    executable: 'powershell.exe',
    detectPaths: [
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ],
    strategy: 'argv',
    sshArgsTemplate: ['-NoExit', '-Command', '{sshCommandPs}'],
    localArgsTemplate: ['-NoExit', '-Command', 'Set-Location -LiteralPath {cwdPs}'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 82,
  },
  {
    id: 'cmd',
    name: 'Command Prompt (cmd.exe)',
    platforms: ['win32'],
    executable: 'cmd.exe',
    detectPaths: ['C:\\Windows\\System32\\cmd.exe'],
    strategy: 'argv',
    sshArgsTemplate: ['/K', '{sshArgs...}'],
    localArgsTemplate: ['/K'],
    passCwdOnLocal: true,
    builtin: true,
    priority: 45,
  },
];

export function normalizePlatform(raw: NodeJS.Platform = process.platform): TerminalPlatform {
  if (raw === 'darwin') return 'darwin';
  if (raw === 'win32') return 'win32';
  return 'linux';
}

function expandHomePath(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function defaultFileExists(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultIsExecutable(candidate: string, platform: TerminalPlatform): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (stat.isDirectory()) {
      // macOS .app bundles are directories
      return platform === 'darwin' && candidate.endsWith('.app');
    }
    if (platform === 'win32') {
      return stat.isFile();
    }
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultRealpath(candidate: string): string | null {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return null;
  }
}

function createDefaultEnv(platform: TerminalPlatform = normalizePlatform()): TerminalLauncherEnv {
  return {
    platform,
    env: process.env,
    fileExists: defaultFileExists,
    isExecutable: (c) => defaultIsExecutable(c, platform),
    readText(candidate) {
      try {
        return fs.readFileSync(candidate, 'utf8');
      } catch {
        return '';
      }
    },
    realpath: defaultRealpath,
  };
}

/**
 * Strictly quote a single argument for PowerShell (`'...'` is completely literal in PowerShell;
 * no `$()`, variable, or backtick expansion occurs inside single quotes).
 */
export function psSingleQuote(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('参数包含非法控制字符');
  }
  return `'${arg.replace(/'/g, "''")}'`;
}

/**
 * Quote an argv array as a POSIX shell command string where every token is single-quoted.
 */
export function posixQuoteArgs(args: string[]): string {
  return args.map((a) => posixShellQuote(a)).join(' ');
}

/**
 * Quote an argv array as a PowerShell call expression (`& 'ssh.exe' '-t' ...`).
 */
export function psQuoteCommand(args: string[]): string {
  if (args.length === 0) return '';
  return `& ${args.map((a) => psSingleQuote(a)).join(' ')}`;
}

/**
 * Parse a user-provided custom command string into argv tokens without invoking a shell.
 * Supports single-quoted, double-quoted, and backslash-escaped tokens.
 */
export function parseCommandTokens(raw: string): string[] {
  if (/[\0\r\n]/.test(raw)) {
    throw new Error('自定义终端命令不能包含换行或空字节');
  }
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaping = false;
  let hasToken = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaping) {
      current += ch;
      escaping = false;
      hasToken = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === '\\')) {
        escaping = true;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      hasToken = true;
    } else if (ch === '"') {
      inDouble = true;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }

  if (inSingle || inDouble) {
    throw new Error('自定义终端命令包含未闭合的引号');
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function assertNoControlChars(val: string, fieldName: string): void {
  if (/[\0\r\n]/.test(val)) {
    throw new Error(`${fieldName} 包含非法控制字符`);
  }
}

function assertSafeSshOptionValue(val: string, fieldName: string): string {
  const trimmed = val.trim();
  if (!trimmed) throw new Error(`缺少有效的 ${fieldName}`);
  assertNoControlChars(trimmed, fieldName);
  if (/\s/.test(trimmed)) {
    throw new Error(`${fieldName} 不能包含空白字符`);
  }
  if (trimmed.startsWith('-')) {
    throw new Error(`${fieldName} 不能以 "-" 开头`);
  }
  return trimmed;
}

function assertSafeUsername(val: string): string {
  const clean = assertSafeSshOptionValue(val, '用户名');
  if (clean.includes('@')) {
    throw new Error('用户名不能包含 "@"');
  }
  return clean;
}

function assertSafeProxyJump(raw: string): string {
  const trimmed = raw.trim();
  assertNoControlChars(trimmed, 'ProxyJump');
  if (/\s/.test(trimmed)) {
    throw new Error('ProxyJump 不能包含空白字符');
  }
  const hops = trimmed.split(',').map((h) => h.trim()).filter(Boolean);
  if (hops.length === 0) {
    throw new Error('ProxyJump 格式无效');
  }
  for (const hop of hops) {
    if (hop.startsWith('-')) {
      throw new Error('ProxyJump 节点不能以 "-" 开头');
    }
  }
  return hops.join(',');
}

function sanitizeTitle(raw: string): string {
  const cleaned = raw.replace(/[\0\r\n\t]+/g, ' ').trim();
  return (cleaned || 'Portside SSH').slice(0, 120);
}

/**
 * Resolve a binary name or absolute path against PATH and optional platform detectPaths.
 * Pure filesystem lookup — never spawns a shell (`which`/`where`).
 */
export function resolveExecutablePath(
  executable: string,
  detectPaths: string[] | undefined,
  envCtx: TerminalLauncherEnv
): string | null {
  const trimmed = executable.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return null;

  const expandedExec = expandHomePath(trimmed);
  const looksLikePath =
    expandedExec.includes('/') ||
    expandedExec.includes('\\') ||
    /^[a-zA-Z]:/.test(expandedExec);

  if (looksLikePath && envCtx.isExecutable(expandedExec)) {
    return expandedExec;
  }

  // Check explicit platform paths (e.g. macOS .app bundles, Homebrew, Windows Program Files)
  if (detectPaths) {
    for (const candidateRaw of detectPaths) {
      const candidate = expandHomePath(candidateRaw);
      if (envCtx.isExecutable(candidate)) {
        return candidate;
      }
    }
  }

  if (looksLikePath) {
    return null;
  }

  // Search PATH directories directly
  const pathEnv = envCtx.env.PATH || envCtx.env.Path || '';
  const pathSep = envCtx.platform === 'win32' ? ';' : ':';
  const dirs = pathEnv.split(pathSep).filter(Boolean);

  const extensions =
    envCtx.platform === 'win32'
      ? (() => {
          const hasExt = /\.[a-zA-Z0-9]+$/.test(expandedExec);
          if (hasExt) return [''];
          const rawExts = (envCtx.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
            .split(';')
            .map((e) => e.trim())
            .filter(Boolean);
          return ['', ...rawExts, ...rawExts.map((e) => e.toLowerCase())];
        })()
      : [''];

  const joinFn = envCtx.platform === 'win32' ? path.win32.join : path.posix.join;

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = joinFn(dir, `${expandedExec}${ext}`);
      if (envCtx.isExecutable(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

export function resolveOpenSshBinary(envCtx: TerminalLauncherEnv): string | null {
  const binName = envCtx.platform === 'win32' ? 'ssh.exe' : 'ssh';
  const detectPaths =
    envCtx.platform === 'win32'
      ? [
          'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
          'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
        ]
      : ['/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh'];
  return resolveExecutablePath(binName, detectPaths, envCtx);
}

/**
 * Build a safe, injection-proof OpenSSH argv array for connecting to an SFTP session's server,
 * switching into the target remote directory, and starting an interactive login shell.
 *
 * Security invariants:
 * - Never includes passwords, passphrases, or inline keys.
 * - Uses `--` before destination and strict validation to block SSH option injection.
 * - Quotes remote path with strict POSIX single-quoting and `cd --` to block remote injection.
 * - Reuses ~/.ssh/config alias when present so OpenSSH applies all config directives & SSH Agent.
 */
export function buildOpenSshArgs(
  target: SessionTerminalTarget,
  remotePath: string,
  sshBinary = 'ssh'
): { args: string[]; willPromptPassword: boolean } {
  if (target.type !== 'sftp') {
    throw new Error('仅支持对远程 SSH/SFTP 会话构建 OpenSSH 命令');
  }

  const normalizedRemotePath = remotePath.trim() || '/';
  assertNoControlChars(normalizedRemotePath, '远程目录路径');
  if (sshBinary.trim().length === 0 || /[\0\r\n]/.test(sshBinary)) {
    throw new Error('无效的 OpenSSH 客户端路径');
  }

  const args: string[] = [sshBinary, '-t'];

  const hasAlias = Boolean(target.sshConfigAlias && target.sshConfigAlias.trim().length > 0);
  let destination: string;

  if (hasAlias) {
    // Pass ~/.ssh/config Host alias directly so system OpenSSH applies HostName, User, Port,
    // IdentityFile, ProxyCommand, ProxyJump, ControlMaster, and SSH Agent natively.
    destination = assertSafeSshOptionValue(target.sshConfigAlias!, 'SSH Config 别名');
    if (target.forwardAgent) {
      args.push('-A');
    }
  } else {
    const host = assertSafeSshOptionValue(target.host || '', '主机地址');
    const username = assertSafeUsername(target.username || '');
    const port =
      typeof target.port === 'number' && Number.isInteger(target.port) && target.port >= 1 && target.port <= 65535
        ? target.port
        : 22;

    if (port !== 22) {
      args.push('-p', String(port));
    }

    if (target.identityFile && target.identityFile.trim()) {
      const idFile = expandHomePath(target.identityFile.trim());
      assertNoControlChars(idFile, '私钥文件路径');
      args.push('-i', idFile);
    }

    if (target.proxyJump && target.proxyJump.trim()) {
      args.push('-J', assertSafeProxyJump(target.proxyJump));
    }

    if (target.forwardAgent) {
      args.push('-A');
    }

    destination = `${username}@${host}`;
  }

  // Safely cd into the target remote directory and replace with interactive login shell.
  // Single-quoting neutralizes $, `, ", ;, |, &, spaces, globs, and quotes.
  const quotedDir = posixShellQuote(normalizedRemotePath);
  const remoteCmd = `cd -- ${quotedDir} || printf 'Warning: failed to enter directory\\n'; exec "\${SHELL:-/bin/sh}" -l`;

  args.push('--', destination, remoteCmd);

  const willPromptPassword =
    target.authMethod === 'password' ||
    (Boolean(target.hasInlinePrivateKey) && !target.identityFile && !hasAlias);

  return { args, willPromptPassword };
}

export interface TemplateContext {
  title: string;
  sshArgs?: string[];
  cwd?: string;
}

/**
 * Expand a data-driven argument template array with placeholder substitution.
 * `{sshArgs...}` expands in-place into individual argv elements without shell parsing.
 */
export function expandArgsTemplate(template: string[], ctx: TemplateContext): string[] {
  const sshArgs = ctx.sshArgs ?? [];
  const sshCommand = sshArgs.length > 0 ? posixQuoteArgs(sshArgs) : '';
  const sshCommandPs = sshArgs.length > 0 ? psQuoteCommand(sshArgs) : '';
  const cwd = ctx.cwd ?? '';
  const cwdPosix = cwd ? posixShellQuote(cwd) : '';
  const cwdPs = cwd ? psSingleQuote(cwd) : '';
  const title = sanitizeTitle(ctx.title);

  const expanded: string[] = [];
  for (const token of template) {
    if (token === '{sshArgs...}') {
      expanded.push(...sshArgs);
      continue;
    }
    const replaced = token
      .replaceAll('{title}', title)
      .replaceAll('{sshCommand}', sshCommand)
      .replaceAll('{sshCommandPs}', sshCommandPs)
      .replaceAll('{cwdPosix}', cwdPosix)
      .replaceAll('{cwdPs}', cwdPs)
      .replaceAll('{cwd}', cwd);
    expanded.push(replaced);
  }
  return expanded;
}

function buildCustomCommandProfile(
  customCommand: string,
  platform: TerminalPlatform
): TerminalProfile | null {
  const trimmed = customCommand.trim();
  if (!trimmed) return null;
  const tokens = parseCommandTokens(trimmed);
  if (tokens.length === 0) return null;

  const [executable, ...rest] = tokens;
  const hasSshPlaceholder = rest.some(
    (tok) =>
      tok === '{sshArgs...}' ||
      tok.includes('{sshCommand}') ||
      tok.includes('{sshCommandPs}')
  );
  const sshArgsTemplate = hasSshPlaceholder ? rest : [...rest, '{sshArgs...}'];
  const localArgsTemplate = rest.filter(
    (tok) =>
      tok !== '{sshArgs...}' &&
      !tok.includes('{sshCommand}') &&
      !tok.includes('{sshCommandPs}')
  );

  return {
    id: CUSTOM_COMMAND_PROFILE_ID,
    name: 'Custom Command',
    platforms: [platform],
    executable,
    strategy: 'argv',
    sshArgsTemplate,
    localArgsTemplate,
    passCwdOnLocal: true,
    builtin: false,
    priority: 100,
  };
}

function buildMacOsAppleScriptInvocation(
  strategy: 'macos-terminal-app' | 'macos-iterm2',
  shellCommand: string
): { executable: string; args: string[] } {
  // Pass the command string strictly via osascript argv (`item 1 of argv`),
  // avoiding all AppleScript string escaping / injection vulnerabilities.
  if (strategy === 'macos-iterm2') {
    return {
      executable: 'osascript',
      args: [
        '-e',
        'on run argv',
        '-e',
        'set cmd to item 1 of argv',
        '-e',
        'tell application "iTerm"',
        '-e',
        'activate',
        '-e',
        'if (count of windows) = 0 then',
        '-e',
        'create window with default profile command cmd',
        '-e',
        'else',
        '-e',
        'tell current window to create tab with default profile command cmd',
        '-e',
        'end if',
        '-e',
        'end tell',
        '-e',
        'end run',
        '--',
        shellCommand,
      ],
    };
  }

  return {
    executable: 'osascript',
    args: [
      '-e',
      'on run argv',
      '-e',
      'set cmd to item 1 of argv',
      '-e',
      'tell application "Terminal"',
      '-e',
      'do script cmd',
      '-e',
      'activate',
      '-e',
      'end tell',
      '-e',
      'end run',
      '--',
      shellCommand,
    ],
  };
}

function detectSystemDefaultId(
  detected: DetectedTerminalInfo[],
  { platform, env, readText, realpath }: TerminalLauncherEnv
): string | null {
  const available = detected.filter((item) => item.available);
  if (platform === 'darwin') {
    const app = env.PORTSIDE_MACOS_SSH_APP?.replace(/\/+$/, '').toLowerCase();
    if (!app) return null;
    return available.find(({ profile, resolvedPath }) =>
      [resolvedPath, ...(profile.detectPaths ?? [])].some((candidate) =>
        candidate?.toLowerCase().split('/contents/')[0] === app
      )
    )?.profile.id ?? null;
  }
  if (platform !== 'linux') return null;

  // Only match installed profiles. Configuration values are never shell commands.
  const match = (value?: string) => {
    if (!value) return null;
    const id = path.posix.basename(value.trim()).toLowerCase().replace(/\.desktop(:.*)?$/, '');
    return available.find(({ profile }) => {
      const executable = path.posix.basename(profile.executable).toLowerCase();
      return id === profile.id.toLowerCase() || id === executable || id.endsWith('.' + executable)
        || (id === 'org.gnome.terminal' && profile.id === 'gnome-terminal');
    })?.profile.id ?? null;
  };

  const explicit = match(env.TERMINAL);
  if (explicit) return explicit;
  const config = env.XDG_CONFIG_HOME || path.posix.join(env.HOME || os.homedir(), '.config');
  const desktops = (env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '')
    .toLowerCase().split(':').filter((name) => /^[\w-]+$/.test(name));
  if (desktops.some((name) => name === 'kde' || name.startsWith('plasma'))) {
    const general = readText(path.posix.join(config, 'kdeglobals')).split(/^\[/m)
      .find((section) => section.startsWith('General]'));
    const kde = match(general?.match(/^TerminalApplication\s*=\s*(.+)$/m)?.[1])
      ?? match(general?.match(/^TerminalService\s*=\s*(.+)$/m)?.[1]);
    if (kde) return kde;
  }

  // Let the XDG helper handle desktop actions, Flatpak and vendor lists when installed.
  if (available.some(({ profile }) => profile.id === 'xdg-terminal-exec')) return 'xdg-terminal-exec';
  for (const prefix of [...desktops.map((name) => name + '-'), '']) {
    const list = readText(path.posix.join(config, prefix + 'xdg-terminals.list'));
    for (const line of list.split(/\r?\n/)) {
      if (!/^[\w.-]+\.desktop(:.*)?$/.test(line.trim())) continue;
      const selected = match(line);
      if (selected) return selected;
    }
  }
  const wrapper = available.find(({ profile }) => profile.id === 'x-terminal-emulator');
  if (!wrapper?.resolvedPath) return null;
  return match(realpath(wrapper.resolvedPath) ?? '') ?? wrapper.profile.id;
}

export function createTerminalLauncher(
  customEnv?: Partial<TerminalLauncherEnv>
): TerminalLauncher {
  const platform = customEnv?.platform ?? normalizePlatform();
  const baseEnv = createDefaultEnv(platform);
  const envCtx: TerminalLauncherEnv = {
    ...baseEnv,
    ...customEnv,
    platform,
  };

  function getAllProfiles(prefs?: TerminalPreferences): TerminalProfile[] {
    const custom = (prefs?.customProfiles ?? []).filter((p) =>
      p.platforms.includes(platform)
    );
    const customIds = new Set(custom.map((p) => p.id));
    const builtins = BUILTIN_TERMINAL_PRESETS.filter(
      (p) => p.platforms.includes(platform) && !customIds.has(p.id)
    );
    // Custom profiles listed alongside built-ins, sorted cleanly by priority
    return [...custom, ...builtins].sort(
      (a, b) => (b.priority ?? 60) - (a.priority ?? 60)
    );
  }

  function detectTerminals(prefs?: TerminalPreferences): TerminalStatusResponse {
    const profiles = getAllProfiles(prefs);
    const terminals: DetectedTerminalInfo[] = profiles.map((profile) => {
      const resolvedPath = resolveExecutablePath(
        profile.executable,
        profile.detectPaths,
        envCtx
      );
      return {
        profile,
        available: Boolean(resolvedPath),
        ...(resolvedPath ? { resolvedPath } : {}),
      };
    });

    const systemDefaultId = detectSystemDefaultId(terminals, envCtx);
    for (const item of terminals) {
      if (systemDefaultId && item.profile.id === systemDefaultId) {
        item.isSystemDefault = true;
      }
    }

    const sshPath = resolveOpenSshBinary(envCtx);
    return {
      platform,
      sshAvailable: Boolean(sshPath),
      ...(sshPath ? { sshPath } : {}),
      systemDefaultId,
      autoTerminalId: systemDefaultId ?? terminals.find((item) => item.available)?.profile.id ?? null,
      preferredTerminalId: prefs?.preferredTerminalId || 'auto',
      terminals,
    };
  }

  function resolveTerminalForLaunch(
    prefs?: TerminalPreferences,
    overrideTerminalId?: string
  ): { profile: TerminalProfile; resolvedPath: string; usedFallback: boolean } {
    const requestedId = overrideTerminalId || prefs?.preferredTerminalId || 'auto';

    // Handle quick custom command mode
    if (requestedId === CUSTOM_COMMAND_PROFILE_ID && prefs?.customCommand?.trim()) {
      const customProfile = buildCustomCommandProfile(prefs.customCommand, platform);
      if (customProfile) {
        const resolved = resolveExecutablePath(customProfile.executable, undefined, envCtx);
        if (!resolved) {
          throw new Error(
            `找不到自定义终端可执行文件：${customProfile.executable}。请检查设置中的自定义终端命令。`
          );
        }
        return { profile: customProfile, resolvedPath: resolved, usedFallback: false };
      }
    }

    const status = detectTerminals(prefs);

    // Explicit preferred terminal (non-auto)
    if (requestedId && requestedId !== 'auto') {
      const exact = status.terminals.find((t) => t.profile.id === requestedId);
      if (exact && exact.available && exact.resolvedPath) {
        return {
          profile: exact.profile,
          resolvedPath: exact.resolvedPath,
          usedFallback: false,
        };
      }
      // If an explicit override was passed in the request and unavailable, throw a clear error
      if (overrideTerminalId) {
        throw new Error(
          exact
            ? `指定的终端「${exact.profile.name}」未安装或不在 PATH 中`
            : `未找到终端配置：${overrideTerminalId}`
        );
      }
    }

    const automatic = status.terminals.find((item) => item.profile.id === status.autoTerminalId);
    if (automatic?.resolvedPath) {
      return {
        profile: automatic.profile,
        resolvedPath: automatic.resolvedPath,
        usedFallback: requestedId !== 'auto' || !status.systemDefaultId,
      };
    }

    // Last-resort $TERMINAL on Linux even if not in preset list
    if (platform === 'linux' && envCtx.env.TERMINAL?.trim()) {
      const envTerm = envCtx.env.TERMINAL.trim();
      const resolved = resolveExecutablePath(envTerm, undefined, envCtx);
      if (resolved) {
        return {
          profile: {
            id: 'env-terminal',
            name: path.posix.basename(envTerm),
            platforms: ['linux'],
            executable: envTerm,
            strategy: 'argv',
            sshArgsTemplate: ['-e', '{sshArgs...}'],
            localArgsTemplate: [],
            passCwdOnLocal: true,
            builtin: false,
          },
          resolvedPath: resolved,
          usedFallback: true,
        };
      }
    }

    throw new Error(
      '未检测到可用的本地终端模拟器。请在「偏好设置 → 终端」中安装终端或配置自定义终端启动命令。'
    );
  }

  function buildLaunchSpec(
    req: TerminalLaunchRequest,
    prefs?: TerminalPreferences,
    overrideTerminalId?: string
  ): ResolvedSpawnSpec {
    const { target, targetPath } = req;
    assertNoControlChars(targetPath, '目标路径');

    const { profile, resolvedPath, usedFallback } = resolveTerminalForLaunch(
      prefs,
      overrideTerminalId
    );

    const title =
      target.type === 'sftp'
        ? `${target.label} — ${targetPath}`
        : `Local — ${targetPath}`;

    if (target.type === 'sftp') {
      const sshBin = resolveOpenSshBinary(envCtx);
      if (!sshBin) {
        throw new Error(
          '未检测到系统 OpenSSH 客户端 (ssh)。请安装 OpenSSH Client 后重试。'
        );
      }

      const { args: sshArgs, willPromptPassword } = buildOpenSshArgs(
        target,
        targetPath,
        sshBin
      );

      if (profile.strategy === 'macos-terminal-app' || profile.strategy === 'macos-iterm2') {
        const scriptCmd = expandArgsTemplate(profile.sshArgsTemplate, {
          title,
          sshArgs,
        }).join(' ');
        const osa = buildMacOsAppleScriptInvocation(profile.strategy, scriptCmd);
        return {
          executable: osa.executable,
          args: osa.args,
          profile,
          usedFallback,
          willPromptPassword,
          commandPreview: posixQuoteArgs(sshArgs),
        };
      }

      const finalArgs = expandArgsTemplate(profile.sshArgsTemplate, {
        title,
        sshArgs,
      });

      return {
        executable: resolvedPath,
        args: finalArgs,
        profile,
        usedFallback,
        willPromptPassword,
        commandPreview: posixQuoteArgs(sshArgs),
      };
    }

    // Local filesystem directory launch
    const localCwd = targetPath.trim() || os.homedir();
    if (profile.strategy === 'macos-terminal-app' || profile.strategy === 'macos-iterm2') {
      const scriptCmd = expandArgsTemplate(profile.localArgsTemplate, {
        title,
        cwd: localCwd,
      }).join(' ');
      const osa = buildMacOsAppleScriptInvocation(profile.strategy, scriptCmd);
      return {
        executable: osa.executable,
        args: osa.args,
        profile,
        usedFallback,
        willPromptPassword: false,
        commandPreview: scriptCmd,
      };
    }

    const finalArgs = expandArgsTemplate(profile.localArgsTemplate, {
      title,
      cwd: localCwd,
    });

    return {
      executable: resolvedPath,
      args: finalArgs,
      cwd: profile.passCwdOnLocal !== false ? localCwd : undefined,
      profile,
      usedFallback,
      willPromptPassword: false,
      commandPreview: `${profile.executable} ${finalArgs.join(' ')}`.trim(),
    };
  }

  async function launch(
    req: TerminalLaunchRequest,
    prefs?: TerminalPreferences,
    overrideTerminalId?: string
  ): Promise<OpenTerminalResponse> {
    const spec = buildLaunchSpec(req, prefs, overrideTerminalId);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishOk = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const finishErr = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const child = spawn(spec.executable, spec.args, {
        cwd: spec.cwd,
        // On Linux/macOS, detached:true creates a new session (setsid) so the terminal survives app exit.
        // On Windows, detached:true passes DETACHED_PROCESS which suppresses console window allocation
        // for CUI binaries (pwsh/powershell/cmd); detached:false + windowsHide:false + child.unref()
        // lets Windows allocate a visible console window without blocking the parent process.
        detached: platform !== 'win32',
        stdio: 'ignore',
        shell: false,
        windowsHide: false,
        env: envCtx.env,
      });

      child.once('error', (err) => {
        finishErr(new Error(`启动终端「${spec.profile.name}」失败：${err.message}`));
      });

      child.once('spawn', () => {
        child.unref();
        finishOk();
      });
    });

    return {
      ok: true,
      terminalId: spec.profile.id,
      terminalName: spec.profile.name,
      targetPath: req.targetPath,
      targetType: req.target.type,
      usedFallback: spec.usedFallback,
      willPromptPassword: spec.willPromptPassword,
      commandPreview: spec.commandPreview,
    };
  }

  return {
    platform,
    getAllProfiles,
    detectTerminals,
    buildLaunchSpec,
    launch,
  };
}

let defaultLauncher: TerminalLauncher | null = null;

export function getDefaultTerminalLauncher(): TerminalLauncher {
  if (!defaultLauncher) {
    defaultLauncher = createTerminalLauncher();
  }
  return defaultLauncher;
}
