import { searchFilter } from '../src/shared/fileTools.ts';
import { getFileOpenPreferences } from './preferences.ts';
import { keepaliveOptions, serverTimeMs } from '../src/shared/connectionPolicy.ts';
import { isDatabase, isOffice } from '../src/shared/office.ts';
import { parseOffice } from './office.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { Response } from 'express';
import mime from 'mime-types';
import ssh2 from 'ssh2';
import type {
  ConnectionPayload,
  FileEntry,
  FileProperties,
  HostKeyChallenge,
  PreviewChunkResponse,
  PreviewResponse,
  SearchResultEntry,
  SessionInfo,
} from '../src/shared/types.ts';
import { trustAndSaveHostKey, verifyKnownHostKey } from './knownHosts.ts';
import {
  assertAuthorizedMutation,
  assertSafeToDeletePath,
  getDeleteSnapshotForPath,
  strictCanonicalMutationPath,
  WriteLockError,
} from './safetyLock.ts';
import { getSandboxInternalPassword, getSandboxStatus, SANDBOX_PROFILE_ID } from './sandboxSftp.ts';
import { expandTilde, resolveSshConfigHost } from './sshConfigParser.ts';
import { getSavedConnectionSecrets } from './vault.ts';

const { Client: SshClient } = ssh2;

export const LOCAL_SESSION_ID = 'local';

interface ActiveSftpSession {
  info: SessionInfo;
  client: ssh2.Client | null;
  jumpClients: ssh2.Client[];
  sftp: ssh2.SFTPWrapper | null;
  clockOffset: number;
  reconnectPayload: ConnectionPayload;
  intentionalClose?: boolean;
}

interface PendingHostKeyChallenge {
  challenge: HostKeyChallenge;
  keyBuffer: Buffer;
  acceptVerifier: (ok: boolean) => void;
  sessionPromise: Promise<SessionInfo>;
  timer: NodeJS.Timeout;
}

const sftpSessions = new Map<string, ActiveSftpSession>();
const pendingChallenges = new Map<string, PendingHostKeyChallenge>();
const sessionSseClients = new Set<Response>();

export function posixShellQuote(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('路径包含非法控制字符');
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

export function registerSessionSseClient(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  sessionSseClients.add(res);

  res.write(`event: snapshot\ndata: ${JSON.stringify(listActiveSessions())}\n\n`);

  const keepalive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepalive);
      sessionSseClients.delete(res);
    }
  }, 20000);

  res.on('close', () => {
    clearInterval(keepalive);
    sessionSseClients.delete(res);
  });
}

function broadcastSessionEvent(event: 'update' | 'removed' | 'snapshot', data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sessionSseClients) {
    try {
      client.write(payload);
    } catch {
      sessionSseClients.delete(client);
    }
  }
}

function markSessionDisconnected(sessionId: string, reason?: string): void {
  const sess = sftpSessions.get(sessionId);
  if (!sess || sess.intentionalClose) return;
  if (sess.info.status === 'disconnected' && !sess.client && !sess.sftp) return;

  const oldClient = sess.client;
  const oldSftp = sess.sftp;
  const oldJumps = sess.jumpClients;
  sess.client = null;
  sess.sftp = null;
  sess.jumpClients = [];

  try {
    oldSftp?.end();
  } catch {
    // Ignore
  }
  try {
    oldClient?.end();
  } catch {
    // Ignore
  }
  for (const jc of oldJumps) {
    try {
      jc.end();
    } catch {
      // Ignore
    }
  }

  sess.info = {
    ...sess.info,
    status: 'disconnected',
    disconnectedAt: Date.now(),
    disconnectReason: reason || sess.info.disconnectReason || '连接已断开',
  };
  broadcastSessionEvent('update', sess.info);
}

const EXTENSION_OVERRIDES: Record<string, { mime: string; lang: string }> = {
  // TypeScript & JavaScript (critical: override mime-types mapping .ts -> video/mp2t!)
  ts: { mime: 'text/typescript', lang: 'typescript' },
  tsx: { mime: 'text/tsx', lang: 'typescript' },
  mts: { mime: 'text/typescript', lang: 'typescript' },
  cts: { mime: 'text/typescript', lang: 'typescript' },
  js: { mime: 'text/javascript', lang: 'javascript' },
  jsx: { mime: 'text/jsx', lang: 'javascript' },
  mjs: { mime: 'text/javascript', lang: 'javascript' },
  cjs: { mime: 'text/javascript', lang: 'javascript' },
  // Markdown
  md: { mime: 'text/markdown', lang: 'markdown' },
  markdown: { mime: 'text/markdown', lang: 'markdown' },
  mdx: { mime: 'text/markdown', lang: 'markdown' },
  // Systems & backend languages (override ambiguous mime-types entries like .rs, .pl, .c)
  rs: { mime: 'text/x-rust', lang: 'rust' },
  go: { mime: 'text/x-go', lang: 'go' },
  py: { mime: 'text/x-python', lang: 'python' },
  pyw: { mime: 'text/x-python', lang: 'python' },
  rb: { mime: 'text/x-ruby', lang: 'ruby' },
  java: { mime: 'text/x-java', lang: 'java' },
  kt: { mime: 'text/x-kotlin', lang: 'kotlin' },
  kts: { mime: 'text/x-kotlin', lang: 'kotlin' },
  scala: { mime: 'text/x-scala', lang: 'scala' },
  swift: { mime: 'text/x-swift', lang: 'swift' },
  dart: { mime: 'text/x-dart', lang: 'dart' },
  c: { mime: 'text/x-c', lang: 'c' },
  h: { mime: 'text/x-c', lang: 'c' },
  cpp: { mime: 'text/x-c++', lang: 'cpp' },
  cc: { mime: 'text/x-c++', lang: 'cpp' },
  cxx: { mime: 'text/x-c++', lang: 'cpp' },
  hpp: { mime: 'text/x-c++', lang: 'cpp' },
  hh: { mime: 'text/x-c++', lang: 'cpp' },
  cs: { mime: 'text/x-csharp', lang: 'csharp' },
  php: { mime: 'text/x-php', lang: 'php' },
  lua: { mime: 'text/x-lua', lang: 'lua' },
  pl: { mime: 'text/x-perl', lang: 'perl' },
  pm: { mime: 'text/x-perl', lang: 'perl' },
  r: { mime: 'text/x-r', lang: 'r' },
  ex: { mime: 'text/x-elixir', lang: 'elixir' },
  exs: { mime: 'text/x-elixir', lang: 'elixir' },
  zig: { mime: 'text/x-zig', lang: 'plaintext' },
  // Web & markup
  html: { mime: 'text/html', lang: 'xml' },
  htm: { mime: 'text/html', lang: 'xml' },
  xml: { mime: 'text/xml', lang: 'xml' },
  css: { mime: 'text/css', lang: 'css' },
  scss: { mime: 'text/x-scss', lang: 'scss' },
  sass: { mime: 'text/x-sass', lang: 'scss' },
  less: { mime: 'text/x-less', lang: 'less' },
  vue: { mime: 'text/x-vue', lang: 'xml' },
  svelte: { mime: 'text/x-svelte', lang: 'xml' },
  astro: { mime: 'text/x-astro', lang: 'xml' },
  graphql: { mime: 'text/x-graphql', lang: 'graphql' },
  gql: { mime: 'text/x-graphql', lang: 'graphql' },
  proto: { mime: 'text/x-protobuf', lang: 'protobuf' },
  // Shell, scripts & config
  sh: { mime: 'text/x-shellscript', lang: 'bash' },
  bash: { mime: 'text/x-shellscript', lang: 'bash' },
  zsh: { mime: 'text/x-shellscript', lang: 'bash' },
  fish: { mime: 'text/x-shellscript', lang: 'bash' },
  ps1: { mime: 'text/x-powershell', lang: 'powershell' },
  bat: { mime: 'text/x-batch', lang: 'dos' },
  cmd: { mime: 'text/x-batch', lang: 'dos' },
  sql: { mime: 'text/x-sql', lang: 'sql' },
  json: { mime: 'application/json', lang: 'json' },
  jsonc: { mime: 'application/json', lang: 'json' },
  json5: { mime: 'application/json', lang: 'json' },
  yaml: { mime: 'text/yaml', lang: 'yaml' },
  yml: { mime: 'text/yaml', lang: 'yaml' },
  toml: { mime: 'text/x-toml', lang: 'ini' },
  ini: { mime: 'text/plain', lang: 'ini' },
  cfg: { mime: 'text/plain', lang: 'ini' },
  conf: { mime: 'text/plain', lang: 'nginx' },
  nginx: { mime: 'text/plain', lang: 'nginx' },
  env: { mime: 'text/plain', lang: 'bash' },
  properties: { mime: 'text/plain', lang: 'properties' },
  dockerfile: { mime: 'text/plain', lang: 'dockerfile' },
  makefile: { mime: 'text/plain', lang: 'makefile' },
  mk: { mime: 'text/plain', lang: 'makefile' },
  cmake: { mime: 'text/plain', lang: 'cmake' },
  gradle: { mime: 'text/x-groovy', lang: 'groovy' },
  tf: { mime: 'text/plain', lang: 'hcl' },
  hcl: { mime: 'text/plain', lang: 'hcl' },
  nix: { mime: 'text/plain', lang: 'nix' },
  diff: { mime: 'text/x-diff', lang: 'diff' },
  patch: { mime: 'text/x-diff', lang: 'diff' },
  tex: { mime: 'text/x-tex', lang: 'latex' },
  log: { mime: 'text/plain', lang: 'plaintext' },
  txt: { mime: 'text/plain', lang: 'plaintext' },
  csv: { mime: 'text/csv', lang: 'plaintext' },
  tsv: { mime: 'text/tab-separated-values', lang: 'plaintext' },
  service: { mime: 'text/plain', lang: 'ini' },
  socket: { mime: 'text/plain', lang: 'ini' },
  timer: { mime: 'text/plain', lang: 'ini' },
  gitignore: { mime: 'text/plain', lang: 'plaintext' },
  dockerignore: { mime: 'text/plain', lang: 'plaintext' },
  editorconfig: { mime: 'text/plain', lang: 'ini' },
  lock: { mime: 'text/plain', lang: 'plaintext' },
};

const KNOWN_TEXT_FILENAMES: Record<string, { mime: string; lang: string }> = {
  dockerfile: { mime: 'text/plain', lang: 'dockerfile' },
  makefile: { mime: 'text/plain', lang: 'makefile' },
  justfile: { mime: 'text/plain', lang: 'makefile' },
  procfile: { mime: 'text/plain', lang: 'yaml' },
  vagrantfile: { mime: 'text/x-ruby', lang: 'ruby' },
  gemfile: { mime: 'text/x-ruby', lang: 'ruby' },
  rakefile: { mime: 'text/x-ruby', lang: 'ruby' },
  'cmakelists.txt': { mime: 'text/plain', lang: 'cmake' },
  license: { mime: 'text/plain', lang: 'plaintext' },
  readme: { mime: 'text/plain', lang: 'plaintext' },
  changelog: { mime: 'text/plain', lang: 'plaintext' },
  '.bashrc': { mime: 'text/x-shellscript', lang: 'bash' },
  '.zshrc': { mime: 'text/x-shellscript', lang: 'bash' },
  '.profile': { mime: 'text/x-shellscript', lang: 'bash' },
  '.bash_profile': { mime: 'text/x-shellscript', lang: 'bash' },
  '.gitignore': { mime: 'text/plain', lang: 'plaintext' },
  '.dockerignore': { mime: 'text/plain', lang: 'plaintext' },
  '.editorconfig': { mime: 'text/plain', lang: 'ini' },
  '.npmrc': { mime: 'text/plain', lang: 'ini' },
  '.env': { mime: 'text/plain', lang: 'bash' },
  'known_hosts': { mime: 'text/plain', lang: 'plaintext' },
  'authorized_keys': { mime: 'text/plain', lang: 'plaintext' },
};

export function resolveFileMimeAndLang(name: string, ext: string, kind: FileEntry['kind']): { mimeType: string; language?: string } {
  if (kind === 'directory') {
    return { mimeType: 'inode/directory' };
  }
  const lowerName = name.toLowerCase();
  if (KNOWN_TEXT_FILENAMES[lowerName]) {
    const hit = KNOWN_TEXT_FILENAMES[lowerName];
    return { mimeType: hit.mime, language: hit.lang };
  }
  if (lowerName.startsWith('.env.')) {
    return { mimeType: 'text/plain', language: 'bash' };
  }
  if (ext && EXTENSION_OVERRIDES[ext]) {
    const hit = EXTENSION_OVERRIDES[ext];
    return { mimeType: hit.mime, language: hit.lang };
  }
  const looked = mime.lookup(name);
  return { mimeType: looked ? String(looked) : 'application/octet-stream' };
}

export function isArchiveFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.jar') ||
    lower.endsWith('.whl') ||
    lower.endsWith('.apk') ||
    lower.endsWith('.epub') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tar.bz2') ||
    lower.endsWith('.tbz2') ||
    lower.endsWith('.tar.xz') ||
    lower.endsWith('.txz') ||
    lower.endsWith('.7z') ||
    lower.endsWith('.rar')
  );
}

export function formatPosixPermissions(mode: number): { permissions: string; octal: string } {
  const m = mode & 0o777;
  const special = mode & 0o7777;
  const chars = [
    m & 0o400 ? 'r' : '-',
    m & 0o200 ? 'w' : '-',
    m & 0o100 ? 'x' : '-',
    m & 0o040 ? 'r' : '-',
    m & 0o020 ? 'w' : '-',
    m & 0o010 ? 'x' : '-',
    m & 0o004 ? 'r' : '-',
    m & 0o002 ? 'w' : '-',
    m & 0o001 ? 'x' : '-',
  ].join('');
  return {
    permissions: chars,
    octal: special.toString(8).padStart(4, '0'),
  };
}

function normalizeRemotePath(p: string): string {
  if (!p) return '/';
  const norm = path.posix.normalize(p.startsWith('/') ? p : '/' + p);
  return norm === '' ? '/' : norm;
}

function getLocalHome(): string {
  const envHome = process.env.PORTSIDE_LOCAL_HOME?.trim();
  if (envHome && fs.existsSync(envHome)) return path.resolve(envHome);
  return os.homedir();
}

function safeOsUsername(): string {
  try {
    return os.userInfo().username || process.env.USER || 'user';
  } catch {
    return process.env.USER || process.env.LOGNAME || 'user';
  }
}

export function getLocalSessionInfo(): SessionInfo {
  return {
    sessionId: LOCAL_SESSION_ID,
    type: 'local',
    label: '本机文件系统',
    host: os.hostname(),
    username: safeOsUsername(),
    homeDir: getLocalHome(),
    platform: process.platform,
    connectedAt: 0,
    status: 'connected',
  };
}

export function listActiveSessions(): SessionInfo[] {
  return [getLocalSessionInfo(), ...Array.from(sftpSessions.values()).map((s) => s.info)];
}

export function getSessionInfo(sessionId: string): SessionInfo | null {
  if (sessionId === LOCAL_SESSION_ID) return getLocalSessionInfo();
  return sftpSessions.get(sessionId)?.info ?? null;
}

export interface SessionTerminalTarget {
  type: 'local' | 'sftp';
  sessionId: string;
  label: string;
  host?: string;
  port?: number;
  username?: string;
  identityFile?: string;
  proxyJump?: string;
  forwardAgent?: boolean;
  sshConfigAlias?: string;
  authMethod?: ConnectionPayload['authMethod'];
  hasInlinePrivateKey?: boolean;
}

/**
 * Returns ONLY non-secret SSH/local session metadata needed to spawn the system OpenSSH client.
 * Passwords, key passphrases, and raw inline private key material are strictly excluded.
 */
export function getSessionTerminalTarget(sessionId: string): SessionTerminalTarget | null {
  if (sessionId === LOCAL_SESSION_ID) {
    const local = getLocalSessionInfo();
    return {
      type: 'local',
      sessionId: LOCAL_SESSION_ID,
      label: local.label,
    };
  }
  const sess = sftpSessions.get(sessionId);
  if (!sess) return null;

  const p = sess.reconnectPayload;
  const profileId = sess.info.profileId || p.id;
  const sshConfigAlias =
    profileId && profileId.startsWith('sshcfg:')
      ? profileId.slice('sshcfg:'.length).trim() || undefined
      : undefined;

  // Never include password, passphrase, or inline privateKey content!
  return {
    type: 'sftp',
    sessionId,
    label: sess.info.label,
    host: p.host || sess.info.host,
    port: p.port || sess.info.port || 22,
    username: p.username || sess.info.username,
    identityFile: p.identityFile?.trim() ? expandTilde(p.identityFile.trim()) : undefined,
    proxyJump: p.proxyJump?.trim() || undefined,
    forwardAgent: Boolean(p.forwardAgent),
    sshConfigAlias,
    authMethod: p.authMethod,
    hasInlinePrivateKey: Boolean(p.privateKey && p.privateKey.trim().length > 0),
  };
}

export function disconnectSession(sessionId: string): boolean {
  const sess = sftpSessions.get(sessionId);
  if (!sess) return false;
  sess.intentionalClose = true;
  try {
    sess.sftp?.end();
  } catch {
    // Ignore
  }
  try {
    sess.client?.end();
  } catch {
    // Ignore
  }
  for (const jc of sess.jumpClients) {
    try {
      jc.end();
    } catch {
      // Ignore
    }
  }
  sftpSessions.delete(sessionId);
  broadcastSessionEvent('removed', { sessionId });
  return true;
}

function buildEntryFromStats(
  name: string,
  fullPath: string,
  st: { mode: number; size: number; mtimeMs: number; atimeMs: number; uid: number; gid: number; isDirectory: boolean; isSymbolicLink: boolean },
  symlinkTarget?: string,
  symlinkIsDir?: boolean
): FileEntry {
  const kind: FileEntry['kind'] = st.isSymbolicLink
    ? 'symlink'
    : st.isDirectory
      ? 'directory'
      : 'file';
  const { permissions, octal } = formatPosixPermissions(st.mode);
  const ext = kind === 'directory' ? '' : path.posix.extname(name).replace(/^\./, '').toLowerCase();
  const { mimeType } = resolveFileMimeAndLang(name, ext, kind);

  return {
    name,
    path: fullPath,
    kind,
    symlinkTarget,
    symlinkIsDir,
    size: st.size || 0,
    mtime: st.mtimeMs || 0,
    atime: st.atimeMs || 0,
    mode: st.mode,
    permissions,
    octal,
    uid: st.uid ?? 0,
    gid: st.gid ?? 0,
    hidden: name.startsWith('.'),
    extension: ext,
    mimeType,
  };
}

function buildConnectConfig(
  params: {
    host: string;
    port: number;
    username: string;
    authMethod: ConnectionPayload['authMethod'];
    password?: string;
    identityFile?: string;
    privateKey?: string;
    passphrase?: string;
    forwardAgent?: boolean;
  },
  hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => void,
  sock?: ssh2.ClientChannel
): ssh2.ConnectConfig {
  const cfg: ssh2.ConnectConfig = {
    host: params.host,
    port: params.port,
    username: params.username,
    readyTimeout: 20000,
    ...keepaliveOptions(getFileOpenPreferences().keepaliveSeconds ?? 15),
    hostVerifier: hostVerifier as unknown as ssh2.ConnectConfig['hostVerifier'],
  };

  if (sock) {
    cfg.sock = sock;
  }

  // Resolve private key from inline content or identityFile
  if (params.privateKey && params.privateKey.trim()) {
    cfg.privateKey = params.privateKey.trim();
    if (params.passphrase) cfg.passphrase = params.passphrase;
  } else if (params.identityFile) {
    const expanded = path.resolve(expandTilde(params.identityFile));
    if (fs.existsSync(expanded)) {
      cfg.privateKey = fs.readFileSync(expanded);
      if (params.passphrase) cfg.passphrase = params.passphrase;
    } else if (params.authMethod === 'key') {
      throw new Error(`找不到私钥文件: ${params.identityFile}`);
    }
  } else if (params.authMethod === 'key' || params.authMethod === 'auto') {
    const defaultKeys = ['id_ed25519', 'id_ecdsa', 'id_rsa'];
    for (const keyName of defaultKeys) {
      const candidate = path.join(os.homedir(), '.ssh', keyName);
      if (fs.existsSync(candidate)) {
        try {
          cfg.privateKey = fs.readFileSync(candidate);
          if (params.passphrase) cfg.passphrase = params.passphrase;
          break;
        } catch {
          // Ignore unreadable default key
        }
      }
    }
  }

  if (params.password && (params.authMethod === 'password' || params.authMethod === 'auto' || !cfg.privateKey)) {
    cfg.password = params.password;
  }

  if (process.env.SSH_AUTH_SOCK && (params.authMethod === 'agent' || params.authMethod === 'auto')) {
    cfg.agent = process.env.SSH_AUTH_SOCK;
    if (params.forwardAgent) {
      cfg.agentForward = true;
    }
  }

  cfg.tryKeyboard = Boolean(params.password);
  return cfg;
}

function parseJumpSpec(hop: string, fallbackUser: string): {
  host: string;
  port: number;
  username: string;
  identityFile?: string;
} {
  const trimmed = hop.trim();
  // Check if hop matches a ~/.ssh/config alias
  const fromCfg = resolveSshConfigHost(trimmed);
  if (fromCfg) return fromCfg;

  let username = fallbackUser;
  let hostPort = trimmed;
  const atIdx = trimmed.indexOf('@');
  if (atIdx >= 0) {
    username = trimmed.slice(0, atIdx);
    hostPort = trimmed.slice(atIdx + 1);
  }
  let host = hostPort;
  let port = 22;
  const colonIdx = hostPort.lastIndexOf(':');
  if (colonIdx > 0 && !hostPort.endsWith(']')) {
    const parsedPort = parseInt(hostPort.slice(colonIdx + 1), 10);
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
      host = hostPort.slice(0, colonIdx);
      port = parsedPort;
    }
  }
  return { host, port, username };
}

async function connectJumpChain(
  proxyJump: string,
  targetHost: string,
  targetPort: number,
  fallbackUser: string,
  passphrase?: string
): Promise<{ sock: ssh2.ClientChannel; jumpClients: ssh2.Client[] }> {
  const hops = proxyJump.split(',').map((s) => s.trim()).filter(Boolean);
  const jumpClients: ssh2.Client[] = [];
  let prevSock: ssh2.ClientChannel | undefined;

  for (let i = 0; i < hops.length; i++) {
    const hopInfo = parseJumpSpec(hops[i], fallbackUser);
    const nextTarget = i + 1 < hops.length
      ? parseJumpSpec(hops[i + 1], fallbackUser)
      : { host: targetHost, port: targetPort };

    const jc = new SshClient();
    const cfg = buildConnectConfig(
      {
        host: hopInfo.host,
        port: hopInfo.port,
        username: hopInfo.username,
        authMethod: hopInfo.identityFile ? 'key' : 'auto',
        identityFile: hopInfo.identityFile,
        passphrase,
      },
      (keyBuf, verify) => {
        const res = verifyKnownHostKey(hopInfo.host, hopInfo.port, keyBuf);
        verify(res.status === 'trusted');
      },
      prevSock
    );

    await new Promise<void>((resolve, reject) => {
      jc.once('ready', () => resolve());
      jc.once('error', (err) => reject(new Error(`ProxyJump 跳板机 ${hopInfo.host} 连接失败: ${err.message}`)));
      jc.connect(cfg);
    });

    jumpClients.push(jc);
    prevSock = await new Promise<ssh2.ClientChannel>((resolve, reject) => {
      jc.forwardOut('127.0.0.1', 0, nextTarget.host, nextTarget.port, (err, stream) => {
        if (err) reject(new Error(`ProxyJump 端口转发失败 (${nextTarget.host}:${nextTarget.port}): ${err.message}`));
        else resolve(stream);
      });
    });
  }

  if (!prevSock) {
    throw new Error('无效的 ProxyJump 配置');
  }
  return { sock: prevSock, jumpClients };
}

export async function connectSshSession(
  rawPayload: ConnectionPayload,
  reuseSessionId?: string
): Promise<{ status: 'connected'; session: SessionInfo } | { status: 'host_key_required'; challenge: HostKeyChallenge }> {
  // Merge saved secrets if connecting via saved profile id
  let password = rawPayload.password;
  let passphrase = rawPayload.passphrase;
  let privateKey = rawPayload.privateKey;
  let host = rawPayload.host.trim();
  let port = Number.isInteger(rawPayload.port) && rawPayload.port > 0 && rawPayload.port <= 65535 ? rawPayload.port : 22;
  let username = rawPayload.username.trim();
  let identityFile = rawPayload.identityFile;
  let proxyJump = rawPayload.proxyJump;
  let authMethod = rawPayload.authMethod || 'auto';
  let forwardAgent = rawPayload.forwardAgent;
  let label = rawPayload.name?.trim() || `${username}@${host}`;

  if (rawPayload.id === SANDBOX_PROFILE_ID) {
    const sb = getSandboxStatus();
    if (sb.running) {
      host = sb.host;
      port = sb.port;
      username = sb.username;
      password = getSandboxInternalPassword();
    } else if (!password) {
      password = getSandboxInternalPassword();
    }
  }

  if (rawPayload.id && rawPayload.id.startsWith('conn-')) {
    const saved = getSavedConnectionSecrets(rawPayload.id);
    if (saved) {
      host = host || saved.profile.host;
      port = rawPayload.port || saved.profile.port;
      username = username || saved.profile.username;
      identityFile = identityFile ?? saved.profile.identityFile;
      proxyJump = proxyJump ?? saved.profile.proxyJump;
      authMethod = rawPayload.authMethod || saved.profile.authMethod;
      forwardAgent = rawPayload.forwardAgent ?? saved.profile.forwardAgent;
      label = rawPayload.name || saved.profile.name;
      password = password || saved.password;
      passphrase = passphrase || saved.passphrase;
      privateKey = privateKey || saved.privateKey;
    }
  }

  if (!host || !username) {
    throw new Error('主机地址和用户名不能为空');
  }

  const storedReconnectPayload: ConnectionPayload = {
    ...rawPayload,
    name: label,
    host,
    port,
    username,
    authMethod,
    password,
    identityFile,
    privateKey,
    passphrase,
    proxyJump,
    forwardAgent,
  };

  let jumpClients: ssh2.Client[] = [];
  let sock: ssh2.ClientChannel | undefined;
  if (proxyJump && proxyJump.trim()) {
    const res = await connectJumpChain(proxyJump.trim(), host, port, username, passphrase);
    sock = res.sock;
    jumpClients = res.jumpClients;
  }

  const client = new SshClient();
  let triggerChallenge!: (challenge: HostKeyChallenge) => void;
  const challengePromise = new Promise<HostKeyChallenge>((resolve) => {
    triggerChallenge = resolve;
  });

  const sessionPromise = new Promise<SessionInfo>((resolve, reject) => {
    let establishedSessionId: string | null = null;
    const cleanupOnError = () => {
      try {
        client.end();
      } catch {
        // Ignore
      }
      for (const jc of jumpClients) {
        try {
          jc.end();
        } catch {
          // Ignore
        }
      }
    };

    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      if (password) {
        finish(prompts.map(() => password!));
      } else {
        finish([]);
      }
    });

    client.on('error', (err) => {
      if (!establishedSessionId) {
        cleanupOnError();
        reject(new Error(err.message || 'SSH 连接失败'));
      } else if (sftpSessions.get(establishedSessionId)?.client === client) {
        markSessionDisconnected(establishedSessionId, err.message || 'SSH 连接中断');
      }
    });

    client.once('ready', () => {
      client.sftp((err, sftp) => {
        if (err) {
          cleanupOnError();
          return reject(new Error(`SFTP 子系统初始化失败: ${err.message}`));
        }
        sftp.on('error', (sErr: Error) => {
          if (establishedSessionId) {
            const current = sftpSessions.get(establishedSessionId);
            if (current && current.client === client) {
              markSessionDisconnected(establishedSessionId, `SFTP 通道异常: ${sErr.message}`);
            }
          }
        });
        const initialPath = rawPayload.initialPath?.trim();
        sftp.realpath(initialPath || '.', (rpErr, absPath) => {
          const existingSess = reuseSessionId ? sftpSessions.get(reuseSessionId) : undefined;
          const homeDir = !rpErr && absPath ? normalizeRemotePath(absPath) : existingSess?.info.homeDir || '/';
          const sessionId = reuseSessionId || `sftp-${crypto.randomUUID()}`;
          establishedSessionId = sessionId;

          // Close any stale handles if reusing an existing sessionId
          if (existingSess) {
            try {
              existingSess.sftp?.end();
            } catch {
              // Ignore
            }
            try {
              existingSess.client?.end();
            } catch {
              // Ignore
            }
            for (const jc of existingSess.jumpClients) {
              try {
                jc.end();
              } catch {
                // Ignore
              }
            }
          }

          const info: SessionInfo = {
            sessionId,
            type: 'sftp',
            label,
            host,
            port,
            username,
            homeDir,
            connectedAt: Date.now(),
            profileId: rawPayload.id,
            status: 'connected',
            disconnectedAt: undefined,
            disconnectReason: undefined,
          };

          sftpSessions.set(sessionId, {
            info,
            client,
            jumpClients,
            sftp,
            clockOffset: getFileOpenPreferences().serverClockOffset ?? 0,
            reconnectPayload: storedReconnectPayload,
            intentionalClose: false,
          });

          const onLost = (reason: string) => {
            const current = sftpSessions.get(sessionId);
            if (!current || current.client !== client) return;
            markSessionDisconnected(sessionId, reason);
          };

          client.once('close', () => onLost('远程服务器关闭了 SSH 连接'));
          client.once('end', () => onLost('SSH 会话已结束'));
          sftp.once('close', () => onLost('SFTP 通道已关闭'));
          for (const jc of jumpClients) {
            jc.once('close', () => onLost('ProxyJump 跳板机连接已断开'));
            jc.once('error', (jErr) => onLost(`ProxyJump 跳板机异常: ${jErr.message}`));
          }

          broadcastSessionEvent('update', info);
          resolve(info);
        });
      });
    });

    const hostVerifier = (keyBuffer: Buffer, verify: (ok: boolean) => void) => {
      const check = verifyKnownHostKey(host, port, keyBuffer);
      if (check.status === 'trusted') {
        verify(true);
        return;
      }

      const challengeId = `hk-${crypto.randomUUID()}`;
      const challenge: HostKeyChallenge = {
        challengeId,
        host,
        port,
        algorithm: check.algorithm,
        fingerprint: check.fingerprint,
        status: check.status,
        previousFingerprint: check.previousFingerprint,
      };

      const timer = setTimeout(() => {
        const pending = pendingChallenges.get(challengeId);
        if (pending) {
          pendingChallenges.delete(challengeId);
          pending.acceptVerifier(false);
        }
      }, 120_000);

      pendingChallenges.set(challengeId, {
        challenge,
        keyBuffer,
        acceptVerifier: verify,
        sessionPromise,
        timer,
      });

      triggerChallenge(challenge);
    };

    try {
      const cfg = buildConnectConfig(
        { host, port, username, authMethod, password, identityFile, privateKey, passphrase, forwardAgent },
        hostVerifier,
        sock
      );
      client.connect(cfg);
    } catch (err) {
      cleanupOnError();
      reject(err);
    }
  });

  // Prevent unhandled rejection if caller takes the challenge branch
  sessionPromise.catch(() => {});

  const raced = await Promise.race([
    sessionPromise.then((session) => ({ status: 'connected' as const, session })),
    challengePromise.then((challenge) => ({ status: 'host_key_required' as const, challenge })),
  ]);

  return raced;
}

export async function reconnectSshSession(
  sessionId: string
): Promise<{ status: 'connected'; session: SessionInfo } | { status: 'host_key_required'; challenge: HostKeyChallenge }> {
  const existing = sftpSessions.get(sessionId);
  if (!existing) {
    throw new Error('会话不存在，无法重连');
  }
  if (existing.info.status === 'connected' && existing.sftp && existing.client) {
    return { status: 'connected', session: existing.info };
  }

  existing.info = {
    ...existing.info,
    status: 'reconnecting',
    disconnectReason: undefined,
  };
  broadcastSessionEvent('update', existing.info);

  try {
    const res = await connectSshSession(existing.reconnectPayload, sessionId);
    return res;
  } catch (err) {
    const cur = sftpSessions.get(sessionId);
    if (cur && cur.info.status === 'reconnecting') {
      cur.info = {
        ...cur.info,
        status: 'disconnected',
        disconnectedAt: Date.now(),
        disconnectReason: err instanceof Error ? err.message : '重新连接失败',
      };
      broadcastSessionEvent('update', cur.info);
    }
    throw err;
  }
}

export async function resolveHostKeyChallenge(
  challengeId: string,
  accept: boolean,
  saveToKnownHosts = true,
  replaceExisting = false
): Promise<{ accepted: boolean; session?: SessionInfo }> {
  const pending = pendingChallenges.get(challengeId);
  if (!pending) {
    throw new Error('主机密钥验证请求已过期或不存在');
  }
  clearTimeout(pending.timer);
  pendingChallenges.delete(challengeId);

  if (!accept) {
    pending.acceptVerifier(false);
    return { accepted: false };
  }

  if (saveToKnownHosts) {
    trustAndSaveHostKey(
      pending.challenge.host,
      pending.challenge.port,
      pending.keyBuffer,
      replaceExisting || pending.challenge.status === 'mismatch'
    );
  }

  pending.acceptVerifier(true);
  const session = await pending.sessionPromise;
  return { accepted: true, session };
}

function getSftp(sessionId: string): ssh2.SFTPWrapper {
  const sess = sftpSessions.get(sessionId);
  if (!sess) throw new Error('SFTP 会话不存在');
  if (sess.info.status !== 'connected' || !sess.sftp) {
    throw new Error('SFTP 连接已断开，请点击重连以恢复会话');
  }
  return sess.sftp;
}

export function isRemoteSessionConnected(sessionId: string): boolean {
  if (sessionId === LOCAL_SESSION_ID) return false;
  const sess = sftpSessions.get(sessionId);
  return Boolean(sess && sess.info.status === 'connected' && sess.client && sess.sftp);
}

/**
 * Execute a read-only or authorized command on a remote SSH session, capturing stdout up to maxBytes.
 * Never allocates a PTY. Rejects if remote server disables SSH exec (e.g. SFTP-only server).
 */
export function execRemoteCommand(
  sessionId: string,
  command: string,
  options?: { maxBytes?: number; timeoutMs?: number }
): Promise<{ stdout: Buffer; stderr: string; exitCode: number; truncated: boolean }> {
  const sess = sftpSessions.get(sessionId);
  if (!sess || sess.info.status !== 'connected' || !sess.client) {
    return Promise.reject(new Error('SSH 会话未连接'));
  }
  const client = sess.client;
  const maxBytes = options?.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = options?.timeoutMs ?? 20_000;

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let exitCode = 0;

    client.exec(command, (err, channel) => {
      if (err) {
        return reject(err);
      }

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          channel.close();
        } catch {
          // Ignore
        }
        reject(new Error('远程命令执行超时'));
      }, timeoutMs);

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else {
          resolve({
            stdout: Buffer.concat(chunks, Math.min(totalBytes, maxBytes)),
            stderr: Buffer.concat(errChunks).toString('utf8').trim(),
            exitCode,
            truncated,
          });
        }
      };

      channel.on('data', (chunk: Buffer) => {
        if (totalBytes < maxBytes) {
          const remaining = maxBytes - totalBytes;
          if (chunk.length <= remaining) {
            chunks.push(chunk);
            totalBytes += chunk.length;
          } else {
            chunks.push(chunk.subarray(0, remaining));
            totalBytes += remaining;
            truncated = true;
            try {
              channel.close();
            } catch {
              // Ignore
            }
          }
        } else {
          truncated = true;
        }
      });

      channel.stderr.on('data', (chunk: Buffer) => {
        if (errChunks.length < 32) errChunks.push(chunk);
      });

      channel.on('exit', (code: number | null) => {
        if (typeof code === 'number') exitCode = code;
      });

      channel.once('close', () => finish());
      channel.once('error', (chErr: Error) => finish(chErr));
    });
  });
}

export function execRemoteCommandStream(
  sessionId: string,
  command: string
): Promise<ssh2.ClientChannel> {
  const sess = sftpSessions.get(sessionId);
  if (!sess || sess.info.status !== 'connected' || !sess.client) {
    return Promise.reject(new Error('SSH 会话未连接'));
  }
  const client = sess.client;
  return new Promise((resolve, reject) => {
    client.exec(command, (err, channel) => {
      if (err) reject(err);
      else resolve(channel);
    });
  });
}

function sftpCall<T>(fn: (cb: (err: Error | null | undefined, res?: T) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fn((err, res) => {
      if (err) reject(err);
      else resolve(res as T);
    });
  });
}

function resolvePathForSession(sessionId: string, inputPath: string): string {
  if (sessionId === LOCAL_SESSION_ID) {
    if (!inputPath || inputPath === '~') return getLocalHome();
    if (inputPath.startsWith('~/')) return path.resolve(getLocalHome(), inputPath.slice(2));
    return path.resolve(inputPath);
  }
  return normalizeRemotePath(inputPath);
}

export function joinSessionPath(sessionId: string, dirPath: string, name: string): string {
  // Block path separators inside a single file/folder name
  const safeName = name.replace(/[\\/]/g, '_');
  if (sessionId === LOCAL_SESSION_ID) {
    return path.join(resolvePathForSession(sessionId, dirPath), safeName);
  }
  return path.posix.join(normalizeRemotePath(dirPath), safeName);
}

export async function listDirectory(sessionId: string, dirPath: string): Promise<{ path: string; entries: FileEntry[] }> {
  const target = resolvePathForSession(sessionId, dirPath);

  if (sessionId === LOCAL_SESSION_ID) {
    let names: string[];
    try {
      names = await fs.promises.readdir(target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') throw new Error(`目录不存在：${target}`);
      if (code === 'ENOTDIR') throw new Error(`目标路径不是目录：${target}`);
      if (code === 'EACCES' || code === 'EPERM') throw new Error(`无权限访问目录：${target}`);
      throw err;
    }
    const entries: FileEntry[] = [];
    await Promise.all(
      names.map(async (name) => {
        const full = path.join(target, name);
        try {
          const lst = await fs.promises.lstat(full);
          let symlinkTarget: string | undefined;
          let symlinkIsDir: boolean | undefined;
          if (lst.isSymbolicLink()) {
            try {
              symlinkTarget = await fs.promises.readlink(full);
              const targetStat = await fs.promises.stat(full);
              symlinkIsDir = targetStat.isDirectory();
            } catch {
              symlinkIsDir = false;
            }
          }
          entries.push(
            buildEntryFromStats(
              name,
              full,
              {
                mode: lst.mode,
                size: lst.size,
                mtimeMs: lst.mtimeMs,
                atimeMs: lst.atimeMs,
                uid: lst.uid,
                gid: lst.gid,
                isDirectory: lst.isDirectory(),
                isSymbolicLink: lst.isSymbolicLink(),
              },
              symlinkTarget,
              symlinkIsDir
            )
          );
        } catch {
          // Skip inaccessible entry
        }
      })
    );
    return { path: target, entries };
  }

  const sftp = getSftp(sessionId);
  let rawList: ssh2.FileEntryWithStats[];
  try {
    rawList = await sftpCall<ssh2.FileEntryWithStats[]>((cb) => sftp.readdir(target, cb));
  } catch (err) {
    const code = (err as { code?: number | string })?.code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === 2 || /no such file/i.test(msg)) {
      throw new Error(`目录不存在：${target}`);
    }
    if (code === 3 || /permission denied/i.test(msg)) {
      throw new Error(`无权限访问目录：${target}`);
    }
    if (/not a directory/i.test(msg)) {
      throw new Error(`目标路径不是目录：${target}`);
    }
    // Some SFTP servers return generic failure (code 4) when path is a file instead of a directory
    try {
      const st = await sftpCall<ssh2.Stats>((cb) => sftp.stat(target, cb));
      if (!st.isDirectory()) {
        throw new Error(`目标路径不是目录：${target}`);
      }
    } catch (statErr) {
      if (statErr instanceof Error && statErr.message.startsWith('目标路径不是目录')) {
        throw statErr;
      }
      const statCode = (statErr as { code?: number | string })?.code;
      const statMsg = statErr instanceof Error ? statErr.message : '';
      if (statCode === 2 || /no such file/i.test(statMsg)) {
        throw new Error(`目录不存在：${target}`);
      }
    }
    throw err;
  }
  const offset = sftpSessions.get(sessionId)?.clockOffset ?? 0;
  const entries: FileEntry[] = [];

  for (const item of rawList) {
    if (item.filename === '.' || item.filename === '..') continue;
    const full = path.posix.join(target, item.filename);
    const attrs = item.attrs;
    const isDir = (attrs.mode & 0o170000) === 0o040000;
    const isLink = (attrs.mode & 0o170000) === 0o120000;
    let symlinkTarget: string | undefined;
    let symlinkIsDir: boolean | undefined;

    if (isLink) {
      try {
        symlinkTarget = await sftpCall<string>((cb) => sftp.readlink(full, cb));
        const st = await sftpCall<ssh2.Stats>((cb) => sftp.stat(full, cb));
        symlinkIsDir = st.isDirectory();
      } catch {
        symlinkIsDir = false;
      }
    }

    entries.push(
      buildEntryFromStats(
        item.filename,
        full,
        {
          mode: attrs.mode,
          size: attrs.size,
          mtimeMs: serverTimeMs(attrs.mtime, offset),
          atimeMs: serverTimeMs(attrs.atime, offset),
          uid: attrs.uid,
          gid: attrs.gid,
          isDirectory: isDir,
          isSymbolicLink: isLink,
        },
        symlinkTarget,
        symlinkIsDir
      )
    );
  }

  return { path: target, entries };
}

export async function listSubdirectories(
  sessionId: string,
  dirPath: string,
  prefix = '',
  limit = 60
): Promise<{ baseDir: string; directories: { name: string; path: string; isSymlink?: boolean }[] }> {
  const target = resolvePathForSession(sessionId, dirPath);
  const needle = prefix.trim().toLowerCase();
  const showHidden = needle.startsWith('.');
  const cap = Math.min(Math.max(1, limit), 120);
  const dirs: { name: string; path: string; isSymlink?: boolean }[] = [];

  if (sessionId === LOCAL_SESSION_ID) {
    const dirents = await fs.promises.readdir(target, { withFileTypes: true });
    for (const d of dirents) {
      const name = d.name;
      if (!showHidden && name.startsWith('.')) continue;
      if (needle && !name.toLowerCase().startsWith(needle)) continue;
      const full = path.join(target, name);
      if (d.isDirectory()) {
        dirs.push({ name, path: full });
      } else if (d.isSymbolicLink()) {
        try {
          const st = await fs.promises.stat(full);
          if (st.isDirectory()) dirs.push({ name, path: full, isSymlink: true });
        } catch {
          // Ignore broken symlink
        }
      }
    }
  } else {
    const sftp = getSftp(sessionId);
    const rawList = await sftpCall<ssh2.FileEntryWithStats[]>((cb) => sftp.readdir(target, cb));
    for (const item of rawList) {
      const name = item.filename;
      if (name === '.' || name === '..') continue;
      if (!showHidden && name.startsWith('.')) continue;
      if (needle && !name.toLowerCase().startsWith(needle)) continue;
      const full = path.posix.join(target, name);
      const isDir = (item.attrs.mode & 0o170000) === 0o040000;
      const isLink = (item.attrs.mode & 0o170000) === 0o120000;
      if (isDir) {
        dirs.push({ name, path: full });
      } else if (isLink) {
        try {
          const st = await sftpCall<ssh2.Stats>((cb) => sftp.stat(full, cb));
          if (st.isDirectory()) dirs.push({ name, path: full, isSymlink: true });
        } catch {
          // Ignore broken symlink
        }
      }
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { baseDir: target, directories: dirs.slice(0, cap) };
}

export async function statPath(sessionId: string, targetPath: string, strict = false): Promise<FileEntry | null> {
  const resolved = resolvePathForSession(sessionId, targetPath);
  try {
    if (sessionId === LOCAL_SESSION_ID) {
      const lst = await fs.promises.lstat(resolved);
      let symlinkTarget: string | undefined;
      let symlinkIsDir: boolean | undefined;
      if (lst.isSymbolicLink()) {
        try {
          symlinkTarget = await fs.promises.readlink(resolved);
          symlinkIsDir = (await fs.promises.stat(resolved)).isDirectory();
        } catch {
          symlinkIsDir = false;
        }
      }
      return buildEntryFromStats(
        path.basename(resolved) || '/',
        resolved,
        {
          mode: lst.mode,
          size: lst.size,
          mtimeMs: lst.mtimeMs,
          atimeMs: lst.atimeMs,
          uid: lst.uid,
          gid: lst.gid,
          isDirectory: lst.isDirectory(),
          isSymbolicLink: lst.isSymbolicLink(),
        },
        symlinkTarget,
        symlinkIsDir
      );
    }

    const sftp = getSftp(sessionId);
    const lst = await sftpCall<ssh2.Stats>((cb) => sftp.lstat(resolved, cb));
    const offset = sftpSessions.get(sessionId)?.clockOffset ?? 0;
    const isLink = lst.isSymbolicLink();
    let symlinkTarget: string | undefined;
    let symlinkIsDir: boolean | undefined;
    if (isLink) {
      try {
        symlinkTarget = await sftpCall<string>((cb) => sftp.readlink(resolved, cb));
        symlinkIsDir = (await sftpCall<ssh2.Stats>((cb) => sftp.stat(resolved, cb))).isDirectory();
      } catch {
        symlinkIsDir = false;
      }
    }
    return buildEntryFromStats(
      path.posix.basename(resolved) || '/',
      resolved,
      {
        mode: lst.mode,
        size: lst.size,
        mtimeMs: serverTimeMs(lst.mtime, offset),
        atimeMs: serverTimeMs(lst.atime, offset),
        uid: lst.uid,
        gid: lst.gid,
        isDirectory: lst.isDirectory(),
        isSymbolicLink: isLink,
      },
      symlinkTarget,
      symlinkIsDir
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (strict && code !== 'ENOENT' && String(code) !== '2') throw error;
    return null;
  }
}

export async function getFileProperties(
  sessionId: string,
  targetPath: string,
  includeSha256 = false
): Promise<FileProperties> {
  const entry = await statPath(sessionId, targetPath);
  if (!entry) throw new Error('文件或目录不存在');

  const props: FileProperties = { ...entry };
  if (entry.kind === 'directory') {
    try {
      const { entries } = await listDirectory(sessionId, entry.path);
      props.itemCount = entries.length;
    } catch {
      // Ignore permission errors
    }
  } else if (includeSha256 && entry.kind === 'file' && entry.size <= 100 * 1024 * 1024) {
    const hash = crypto.createHash('sha256');
    const stream = createSessionReadStream(sessionId, entry.path);
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (chunk) => hash.update(chunk));
      stream.once('end', () => resolve());
      stream.once('error', reject);
    });
    props.sha256 = hash.digest('hex');
  }

  return props;
}

export async function createDirectory(sessionId: string, dirPath: string): Promise<void> {
  const canonical = strictCanonicalMutationPath(sessionId, dirPath);
  assertAuthorizedMutation('mkdir', sessionId, canonical);

  if (sessionId === LOCAL_SESSION_ID) {
    await fs.promises.mkdir(canonical, { recursive: true });
    return;
  }
  const sftp = getSftp(sessionId);
  const parts = canonical.split('/').filter(Boolean);
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    const exists = await statPath(sessionId, acc);
    if (!exists) {
      await sftpCall<void>((cb) => sftp.mkdir(acc, cb));
    }
  }
}

export async function createNewFile(sessionId: string, filePath: string, content = ''): Promise<void> {
  const canonical = strictCanonicalMutationPath(sessionId, filePath);
  assertAuthorizedMutation('create-file', sessionId, canonical);

  if (sessionId === LOCAL_SESSION_ID) {
    await fs.promises.writeFile(canonical, content, 'utf8');
    return;
  }
  const ws = createSessionWriteStream(sessionId, canonical);
  await new Promise<void>((resolve, reject) => {
    ws.once('close', () => resolve());
    ws.once('error', reject);
    ws.end(Buffer.from(content, 'utf8'));
  });
}

export async function renamePath(
  sessionId: string,
  oldPath: string,
  newPath: string,
  options?: { overwrite?: boolean; transfer?: boolean }
): Promise<void> {
  const homeDir = getSessionInfo(sessionId)?.homeDir;
  const from = strictCanonicalMutationPath(sessionId, oldPath);
  const to = strictCanonicalMutationPath(sessionId, newPath);
  if (from === '/' || to === '/') {
    throw new WriteLockError('安全拦截：不允许重命名根目录', 403, 'PROTECTED_PATH');
  }
  if (from === to) return;
  // Prevent renaming away protected directories (home, .ssh, system directories)
  assertSafeToDeletePath(sessionId, from, homeDir);
  assertAuthorizedMutation('rename', sessionId, from);
  assertAuthorizedMutation('rename', sessionId, to);

  if (sessionId === LOCAL_SESSION_ID) {
    await fs.promises.rename(from, to);
    return;
  }

  const sftp = getSftp(sessionId);
  // 1. Prefer OpenSSH posix-rename@openssh.com when overwriting on remote SFTP
  const sftpExt = sftp as unknown as {
    ext_openssh_rename?: (src: string, dst: string, cb: (err?: Error | null) => void) => void;
  };
  if (options?.overwrite && typeof sftpExt.ext_openssh_rename === 'function') {
    try {
      await sftpCall<void>((cb) => sftpExt.ext_openssh_rename!(from, to, cb));
      return;
    } catch {
      // Fall through to standard SFTP rename / remote mv
    }
  }

  // 2. Standard server-side SFTP rename (zero client traffic)
  try {
    await sftpCall<void>((cb) => sftp.rename(from, to, cb));
    return;
  } catch (renameErr) {
    if (options?.transfer) throw renameErr;
    // 3. Cross-mount / EXDEV fallback on remote host: execute remote native `mv` via SSH exec
    //    (strictly single-quoted, inside the already-verified ActiveWriteGrant — never streams through client!)
    const sess = sftpSessions.get(sessionId);
    if (sess && sess.info.status === 'connected' && sess.client) {
      const flag = options?.overwrite ? '-f' : '-n';
      const cmd = `mv ${flag} -- ${posixShellQuote(from)} ${posixShellQuote(to)}`;
      try {
        const res = await execRemoteCommand(sessionId, cmd, { maxBytes: 16 * 1024, timeoutMs: 30_000 });
        if (res.exitCode === 0) {
          return;
        }
        if (res.stderr) {
          throw new Error(`远程移动失败: ${res.stderr}`);
        }
      } catch (execErr) {
        // Re-throw informative remote mv error if exec succeeded with non-zero, otherwise throw original sftp error
        if (execErr instanceof Error && execErr.message.startsWith('远程移动失败:')) {
          throw execErr;
        }
      }
    }
    throw renameErr;
  }
}

const MAX_DELETE_DEPTH = 128;

async function safeDeleteNode(
  sessionId: string,
  nodePath: string,
  rootCanonical: string,
  homeDir: string | undefined,
  depth: number
): Promise<void> {
  if (depth > MAX_DELETE_DEPTH) {
    throw new WriteLockError('安全拦截：目录层级过深，已中止递归删除', 403, 'MAX_DEPTH_EXCEEDED');
  }

  const canonical = assertSafeToDeletePath(sessionId, nodePath, homeDir);
  const sep = sessionId === LOCAL_SESSION_ID ? path.sep : '/';
  if (canonical !== rootCanonical && !canonical.startsWith(rootCanonical + sep)) {
    throw new WriteLockError(
      `安全拦截：检测到越界删除目标 (${canonical})，已立即中止`,
      403,
      'PATH_ESCAPE'
    );
  }

  // Re-verify active non-revoked grant on every node so panic-lock halts immediately
  assertAuthorizedMutation('delete', sessionId, canonical);

  if (sessionId === LOCAL_SESSION_ID) {
    let lst: fs.Stats;
    try {
      lst = await fs.promises.lstat(canonical);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw err;
    }

    // CRITICAL: Never follow symlinks — unlink only the symlink itself!
    if (lst.isSymbolicLink()) {
      await fs.promises.unlink(canonical);
      return;
    }

    if (lst.isDirectory()) {
      const names = await fs.promises.readdir(canonical);
      for (const name of names) {
        if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
          throw new WriteLockError(`安全拦截：非法子项名称 (${name})`, 403, 'INVALID_CHILD_NAME');
        }
        const childPath = path.join(canonical, name);
        await safeDeleteNode(sessionId, childPath, rootCanonical, homeDir, depth + 1);
      }
      await fs.promises.rmdir(canonical);
      return;
    }

    await fs.promises.unlink(canonical);
    return;
  }

  const sftp = getSftp(sessionId);
  let lst: ssh2.Stats;
  try {
    lst = await sftpCall<ssh2.Stats>((cb) => sftp.lstat(canonical, cb));
  } catch {
    return;
  }

  // CRITICAL: Never follow symlinks on SFTP — unlink only the symlink itself!
  if (lst.isSymbolicLink()) {
    await sftpCall<void>((cb) => sftp.unlink(canonical, cb));
    return;
  }

  if (lst.isDirectory()) {
    const rawList = await sftpCall<ssh2.FileEntryWithStats[]>((cb) => sftp.readdir(canonical, cb));
    for (const item of rawList) {
      if (item.filename === '.' || item.filename === '..') continue;
      if (!item.filename || /[\\/]/.test(item.filename)) {
        throw new WriteLockError(`安全拦截：非法远程子项名称 (${item.filename})`, 403, 'INVALID_CHILD_NAME');
      }
      const childPath = path.posix.join(canonical, item.filename);
      await safeDeleteNode(sessionId, childPath, rootCanonical, homeDir, depth + 1);
    }
    await sftpCall<void>((cb) => sftp.rmdir(canonical, cb));
    return;
  }

  await sftpCall<void>((cb) => sftp.unlink(canonical, cb));
}

// Never recurse during move cleanup. New children must survive even if they appeared mid-transfer.
export async function removeTransferEntry(id: string, file: string, directory = false) {
  const target = assertSafeToDeletePath(id, file, getSessionInfo(id)?.homeDir);
  assertAuthorizedMutation('delete', id, target);
  if (id === LOCAL_SESSION_ID) {
    if (directory) await fs.promises.rmdir(target);
    else await fs.promises.unlink(target);
  } else {
    const sftp = getSftp(id);
    await sftpCall<void>(cb => directory ? sftp.rmdir(target, cb) : sftp.unlink(target, cb));
  }
}

export async function deletePathRecursive(sessionId: string, targetPath: string): Promise<void> {
  const homeDir = getSessionInfo(sessionId)?.homeDir;
  const rootCanonical = assertSafeToDeletePath(sessionId, targetPath, homeDir);
  assertAuthorizedMutation('delete', sessionId, rootCanonical);

  // Verify live lstat kind matches the snapshot inspected during authorization (anti-TOCTOU / anti-wrong-file)
  const expectedSnapshot = getDeleteSnapshotForPath(rootCanonical);
  if (expectedSnapshot && expectedSnapshot.kind !== 'new') {
    const live = await statPath(sessionId, rootCanonical);
    if (!live) return;
    if (live.kind !== expectedSnapshot.kind) {
      throw new WriteLockError(
        `安全拦截：目标 ${rootCanonical} 的文件类型在确认后发生变化 (${expectedSnapshot.kind} -> ${live.kind})，已中止删除`,
        409,
        'TARGET_CHANGED'
      );
    }
  }

  await safeDeleteNode(sessionId, rootCanonical, rootCanonical, homeDir, 0);
}

export async function chmodPath(
  sessionId: string,
  targetPath: string,
  mode: number,
  recursive = false
): Promise<void> {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
    throw new Error('无效的八进制权限值');
  }
  const canonical = strictCanonicalMutationPath(sessionId, targetPath);
  if (canonical === '/') {
    throw new WriteLockError('安全拦截：禁止修改根目录权限', 403, 'PROTECTED_PATH');
  }
  assertAuthorizedMutation('chmod', sessionId, canonical);

  if (sessionId === LOCAL_SESSION_ID) {
    const lst = await fs.promises.lstat(canonical);
    if (lst.isSymbolicLink()) return;
    await fs.promises.chmod(canonical, mode);
    if (recursive && lst.isDirectory()) {
      const children = await fs.promises.readdir(canonical);
      for (const child of children) {
        if (!child || child === '.' || child === '..' || /[\\/]/.test(child)) continue;
        await chmodPath(sessionId, path.join(canonical, child), mode, true);
      }
    }
    return;
  }

  const sftp = getSftp(sessionId);
  const st = await statPath(sessionId, canonical);
  if (st?.kind === 'symlink') return;
  await sftpCall<void>((cb) => sftp.chmod(canonical, mode, cb));
  if (recursive && st?.kind === 'directory') {
    const { entries } = await listDirectory(sessionId, canonical);
    for (const child of entries) {
      if (child.kind !== 'symlink') {
        await chmodPath(sessionId, child.path, mode, true);
      }
    }
  }
}

export function createSessionReadStream(sessionId: string, filePath: string, options?: { start?: number; end?: number }): Readable {
  const resolved = resolvePathForSession(sessionId, filePath);
  if (sessionId === LOCAL_SESSION_ID) {
    return fs.createReadStream(resolved, { highWaterMark: 64 * 1024, ...options });
  }
  const sftp = getSftp(sessionId);
  return sftp.createReadStream(resolved, { highWaterMark: 64 * 1024, ...options });
}

export function createSessionWriteStream(sessionId: string, filePath: string, exclusive = false, mode = 0o666, start = 0): Writable {
  const canonical = strictCanonicalMutationPath(sessionId, filePath);
  assertAuthorizedMutation('write', sessionId, canonical);
  if (sessionId === LOCAL_SESSION_ID) {
    return fs.createWriteStream(canonical, { highWaterMark: 64 * 1024, mode, start, flags: start ? 'r+' : exclusive ? 'wx' : 'w' });
  }
  const sftp = getSftp(sessionId);
  return sftp.createWriteStream(canonical, { highWaterMark: 64 * 1024, mode, start, flags: start ? 'r+' : exclusive ? 'wx' : 'w' });
}

function readStreamChunk(stream: Readable, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const done = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, Math.min(total, maxBytes)));
    };

    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= maxBytes) {
        stream.destroy();
        done();
      }
    });
    stream.once('end', done);
    stream.once('close', done);
    stream.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

export function formatHexPreview(buf: Buffer, baseOffset = 0): string {
  const lines: string[] = [];
  for (let offset = 0; offset < buf.length; offset += 16) {
    const slice = buf.subarray(offset, offset + 16);
    const hex = Array.from(slice).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = Array.from(slice).map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${(baseOffset + offset).toString(16).padStart(8, '0')}  ${hex.padEnd(47, ' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}

export const PREVIEW_LIMITS = {
  TEXT_DIRECT_LIMIT: 512 * 1024, // 512 KB: load directly in full
  TEXT_HARD_LIMIT: 50 * 1024 * 1024, // 50 MB: reject text/code/markdown/editor preview
  TEXT_CHUNK_SIZE: 256 * 1024, // 256 KB per scroll-load chunk
  IMAGE_DIRECT_LIMIT: 15 * 1024 * 1024, // 15 MB: load image directly
  IMAGE_HARD_LIMIT: 50 * 1024 * 1024, // 50 MB: hard reject oversized image
  PDF_DIRECT_LIMIT: 25 * 1024 * 1024, // 25 MB: load PDF directly
  PDF_HARD_LIMIT: 100 * 1024 * 1024, // 100 MB: hard reject oversized PDF
  HEX_CHUNK_SIZE: 16 * 1024, // 16 KB per hex scroll-load chunk
  MAX_CLIENT_CHUNK_SIZE: 512 * 1024, // Server-side ceiling on chunk endpoint
} as const;

/**
 * Trims trailing incomplete UTF-8 multi-byte sequence when slicing mid-file,
 * ensuring chunk boundaries never split a multi-byte character.
 */
function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  const checkLen = Math.min(4, buf.length);
  for (let back = 1; back <= checkLen; back++) {
    const byte = buf[buf.length - back];
    // Continuation byte (10xxxxxx): keep walking back to find lead byte
    if ((byte & 0xc0) === 0x80) continue;
    // ASCII byte (0xxxxxxx): complete sequence
    if ((byte & 0x80) === 0x00) return buf;
    // Multi-byte lead byte: determine expected UTF-8 sequence length
    let expectedLen = 1;
    if ((byte & 0xe0) === 0xc0) expectedLen = 2;
    else if ((byte & 0xf0) === 0xe0) expectedLen = 3;
    else if ((byte & 0xf8) === 0xf0) expectedLen = 4;
    if (back < expectedLen) {
      return buf.subarray(0, buf.length - back);
    }
    return buf;
  }
  return buf;
}

export async function readByteRange(
  sessionId: string,
  filePath: string,
  offset: number,
  length: number,
  totalSize: number
): Promise<Buffer> {
  if (totalSize <= 0 || offset >= totalSize || length <= 0) {
    return Buffer.alloc(0);
  }
  const end = Math.min(totalSize - 1, offset + length - 1);
  return readStreamChunk(
    createSessionReadStream(sessionId, filePath, { start: offset, end }),
    end - offset + 1
  );
}

async function readUtf8Chunk(
  sessionId: string,
  filePath: string,
  offset: number,
  length: number,
  totalSize: number
): Promise<{ content: string; bytesRead: number; nextOffset: number; hasMore: boolean }> {
  const raw = await readByteRange(sessionId, filePath, offset, length, totalSize);
  const reachedEof = offset + raw.length >= totalSize;
  const safeBuf = reachedEof ? raw : trimIncompleteUtf8Tail(raw);
  const finalBuf = safeBuf.length > 0 ? safeBuf : raw;
  const nextOffset = offset + finalBuf.length;
  return {
    content: finalBuf.toString('utf8'),
    bytesRead: finalBuf.length,
    nextOffset,
    hasMore: nextOffset < totalSize,
  };
}

async function buildTextPreviewResponse(params: {
  sessionId: string;
  filePath: string;
  kind: 'text' | 'markdown';
  mimeType: string;
  size: number;
  language?: string;
  streamUrl: string;
  confirmed: boolean;
}): Promise<PreviewResponse> {
  const { sessionId, filePath, kind, mimeType, size, language, streamUrl, confirmed } = params;

  if (size > PREVIEW_LIMITS.TEXT_HARD_LIMIT) {
    return {
      kind,
      policy: 'reject',
      mimeType,
      size,
      truncated: true,
      editable: false,
      language,
      streamUrl,
      hardLimit: PREVIEW_LIMITS.TEXT_HARD_LIMIT,
      confirmThreshold: PREVIEW_LIMITS.TEXT_DIRECT_LIMIT,
    };
  }

  if (size > PREVIEW_LIMITS.TEXT_DIRECT_LIMIT && !confirmed) {
    return {
      kind,
      policy: 'confirm',
      mimeType,
      size,
      truncated: false,
      editable: false,
      language,
      streamUrl,
      chunked: true,
      chunkSize: PREVIEW_LIMITS.TEXT_CHUNK_SIZE,
      confirmThreshold: PREVIEW_LIMITS.TEXT_DIRECT_LIMIT,
      hardLimit: PREVIEW_LIMITS.TEXT_HARD_LIMIT,
    };
  }

  if (size > PREVIEW_LIMITS.TEXT_DIRECT_LIMIT) {
    const chunk = await readUtf8Chunk(sessionId, filePath, 0, PREVIEW_LIMITS.TEXT_CHUNK_SIZE, size);
    return {
      kind,
      policy: 'load',
      mimeType,
      size,
      truncated: chunk.hasMore,
      editable: false,
      language,
      content: chunk.content,
      streamUrl,
      chunked: true,
      loadedBytes: chunk.nextOffset,
      nextOffset: chunk.nextOffset,
      hasMore: chunk.hasMore,
      chunkSize: PREVIEW_LIMITS.TEXT_CHUNK_SIZE,
      confirmThreshold: PREVIEW_LIMITS.TEXT_DIRECT_LIMIT,
      hardLimit: PREVIEW_LIMITS.TEXT_HARD_LIMIT,
    };
  }

  const chunk = await readUtf8Chunk(sessionId, filePath, 0, size, size);
  return {
    kind,
    policy: 'load',
    mimeType,
    size,
    truncated: false,
    editable: true,
    language,
    content: chunk.content,
    streamUrl,
    chunked: false,
    loadedBytes: chunk.nextOffset,
    nextOffset: chunk.nextOffset,
    hasMore: false,
  };
}

export async function previewFile(
  sessionId: string,
  filePath: string,
  forcedMode: 'auto' | 'markdown' | 'code' | 'editor' | 'image' | 'media' | 'office' | 'pdf' | 'archive' | 'hex' = 'auto',
  confirmed = false,
  signal?: AbortSignal
): Promise<PreviewResponse> {
  const entry = await statPath(sessionId, filePath);
  if (!entry) throw new Error('文件不存在');
  if (entry.kind === 'directory') throw new Error('无法直接预览目录');

  const streamUrl = `/api/fs/stream?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(entry.path)}`;
  const { mimeType, language } = resolveFileMimeAndLang(entry.name, entry.extension, entry.kind);

  const buildImageResponse = (): PreviewResponse => {
    if (entry.size > PREVIEW_LIMITS.IMAGE_HARD_LIMIT) {
      return {
        kind: 'image',
        policy: 'reject',
        mimeType,
        size: entry.size,
        truncated: false,
        editable: false,
        hardLimit: PREVIEW_LIMITS.IMAGE_HARD_LIMIT,
        confirmThreshold: PREVIEW_LIMITS.IMAGE_DIRECT_LIMIT,
      };
    }
    if (entry.size > PREVIEW_LIMITS.IMAGE_DIRECT_LIMIT && !confirmed) {
      return {
        kind: 'image',
        policy: 'confirm',
        mimeType,
        size: entry.size,
        truncated: false,
        editable: false,
        confirmThreshold: PREVIEW_LIMITS.IMAGE_DIRECT_LIMIT,
        hardLimit: PREVIEW_LIMITS.IMAGE_HARD_LIMIT,
      };
    }
    return {
      kind: 'image',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
    };
  };

  const buildPdfResponse = (): PreviewResponse => {
    if (entry.size > PREVIEW_LIMITS.PDF_HARD_LIMIT) {
      return {
        kind: 'pdf',
        policy: 'reject',
        mimeType: 'application/pdf',
        size: entry.size,
        truncated: false,
        editable: false,
        hardLimit: PREVIEW_LIMITS.PDF_HARD_LIMIT,
        confirmThreshold: PREVIEW_LIMITS.PDF_DIRECT_LIMIT,
      };
    }
    if (entry.size > PREVIEW_LIMITS.PDF_DIRECT_LIMIT && !confirmed) {
      return {
        kind: 'pdf',
        policy: 'confirm',
        mimeType: 'application/pdf',
        size: entry.size,
        truncated: false,
        editable: false,
        confirmThreshold: PREVIEW_LIMITS.PDF_DIRECT_LIMIT,
        hardLimit: PREVIEW_LIMITS.PDF_HARD_LIMIT,
      };
    }
    return {
      kind: 'pdf',
      policy: 'load',
      mimeType: 'application/pdf',
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
    };
  };

  const buildHexResponse = async (): Promise<PreviewResponse> => {
    const buf = await readByteRange(sessionId, entry.path, 0, PREVIEW_LIMITS.HEX_CHUNK_SIZE, entry.size);
    const hasMore = buf.length < entry.size;
    return {
      kind: 'binary',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: hasMore,
      editable: false,
      hexPreview: formatHexPreview(buf, 0),
      streamUrl,
      chunked: hasMore,
      loadedBytes: buf.length,
      nextOffset: buf.length,
      hasMore,
      chunkSize: PREVIEW_LIMITS.HEX_CHUNK_SIZE,
    };
  };

  const extension = entry.extension.toLowerCase();
  if (forcedMode === 'office' || (forcedMode === 'auto' && (isOffice(extension) || isDatabase(extension)))) {
    const hardLimit = 20 * 1024 * 1024;
    const confirmThreshold = 5 * 1024 * 1024;
    const info = { kind: 'office' as const, size: entry.size, mimeType, editable: false,
      truncated: false, hardLimit, confirmThreshold };
    if (entry.size > hardLimit) return { ...info, policy: 'reject' };
    if (!confirmed && entry.size > confirmThreshold) return { ...info, policy: 'confirm' };
    if (!isOffice(extension) && !isDatabase(extension)) return { ...info, policy: 'load' };
    signal?.throwIfAborted();
    const bytes = await readByteRange(sessionId, entry.path, 0, entry.size, entry.size);
    const office = await parseOffice(bytes, extension, signal);
    return { ...info, policy: 'load', office: office ?? undefined };
  }

  // Explicit user-selected open modes take top precedence
  if (forcedMode === 'archive') {
    return {
      kind: 'archive',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
    };
  }
  if (forcedMode === 'image') {
    return buildImageResponse();
  }
  if (forcedMode === 'media') {
    const mediaKind = mimeType.startsWith('audio/') ? 'audio' : 'video';
    return {
      kind: mediaKind,
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
      streaming: true,
    };
  }
  if (forcedMode === 'pdf') {
    return buildPdfResponse();
  }
  if (forcedMode === 'hex') {
    return buildHexResponse();
  }
  if (forcedMode === 'markdown' || forcedMode === 'code' || forcedMode === 'editor') {
    return buildTextPreviewResponse({
      sessionId,
      filePath: entry.path,
      kind: forcedMode === 'markdown' ? 'markdown' : 'text',
      mimeType: mimeType === 'application/octet-stream' ? 'text/plain' : mimeType,
      size: entry.size,
      language: language || (forcedMode === 'markdown' ? 'markdown' : undefined),
      streamUrl,
      confirmed,
    });
  }

  // Auto detection: Archive files before binary fallback
  if (isArchiveFilename(entry.name)) {
    return {
      kind: 'archive',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
    };
  }

  // Auto detection: Markdown and known source/code/text files BEFORE media checks (prevents .ts -> video/mp2t!)
  const isMarkdown = entry.extension === 'md' || entry.extension === 'markdown' || entry.extension === 'mdx';
  if (isMarkdown) {
    return buildTextPreviewResponse({
      sessionId,
      filePath: entry.path,
      kind: 'markdown',
      mimeType: 'text/markdown',
      size: entry.size,
      language: 'markdown',
      streamUrl,
      confirmed,
    });
  }

  if (language || mimeType.startsWith('text/') || mimeType === 'application/json') {
    return buildTextPreviewResponse({
      sessionId,
      filePath: entry.path,
      kind: 'text',
      mimeType,
      size: entry.size,
      language,
      streamUrl,
      confirmed,
    });
  }

  if (mimeType.startsWith('image/')) {
    return buildImageResponse();
  }
  if (mimeType.startsWith('audio/')) {
    return {
      kind: 'audio',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
      streaming: true,
    };
  }
  if (mimeType.startsWith('video/')) {
    return {
      kind: 'video',
      policy: 'load',
      mimeType,
      size: entry.size,
      truncated: false,
      editable: false,
      streamUrl,
      streaming: true,
    };
  }
  if (mimeType === 'application/pdf') {
    return buildPdfResponse();
  }

  // Unknown MIME type: probe ONLY the first 4 KB to detect binary vs text
  const probe = await readByteRange(sessionId, entry.path, 0, 4096, entry.size);
  const hasNullByte = probe.includes(0);

  if (!hasNullByte) {
    return buildTextPreviewResponse({
      sessionId,
      filePath: entry.path,
      kind: 'text',
      mimeType: mimeType === 'application/octet-stream' ? 'text/plain' : mimeType,
      size: entry.size,
      language,
      streamUrl,
      confirmed,
    });
  }

  return buildHexResponse();
}

export async function previewFileChunk(
  sessionId: string,
  filePath: string,
  mode: 'text' | 'hex',
  offset: number,
  requestedLength?: number
): Promise<PreviewChunkResponse> {
  const entry = await statPath(sessionId, filePath);
  if (!entry) throw new Error('文件不存在');
  if (entry.kind === 'directory') throw new Error('无法直接预览目录');

  const safeOffset = Number.isFinite(offset) && offset >= 0 ? Math.floor(offset) : 0;

  if (mode === 'hex') {
    const chunkLen = Math.min(
      Math.max(4096, Math.floor(requestedLength || PREVIEW_LIMITS.HEX_CHUNK_SIZE)),
      64 * 1024
    );
    const buf = await readByteRange(sessionId, entry.path, safeOffset, chunkLen, entry.size);
    const nextOffset = safeOffset + buf.length;
    return {
      offset: safeOffset,
      nextOffset,
      bytesRead: buf.length,
      totalSize: entry.size,
      hasMore: nextOffset < entry.size,
      hexPreview: formatHexPreview(buf, safeOffset),
    };
  }

  // Enforce hard limit for text/code/markdown scroll chunking
  const tail = entry.extension === 'log' && safeOffset === Math.max(0, entry.size - 65536) && requestedLength === 65536;
  if (!tail && entry.size > PREVIEW_LIMITS.TEXT_HARD_LIMIT) {
    throw new Error('文件超过预览上限，请下载后查看');
  }

  const chunkLen = Math.min(
    Math.max(16 * 1024, Math.floor(requestedLength || PREVIEW_LIMITS.TEXT_CHUNK_SIZE)),
    PREVIEW_LIMITS.MAX_CLIENT_CHUNK_SIZE
  );
  const chunk = await readUtf8Chunk(sessionId, entry.path, safeOffset, chunkLen, entry.size);
  return {
    offset: safeOffset,
    nextOffset: chunk.nextOffset,
    bytesRead: chunk.bytesRead,
    totalSize: entry.size,
    hasMore: chunk.hasMore,
    content: chunk.content,
  };
}

export async function saveFileContent(sessionId: string, filePath: string, content: string): Promise<void> {
  const canonical = strictCanonicalMutationPath(sessionId, filePath);
  assertAuthorizedMutation('write', sessionId, canonical);

  if (sessionId === LOCAL_SESSION_ID) {
    await fs.promises.writeFile(canonical, content, 'utf8');
    return;
  }
  const ws = createSessionWriteStream(sessionId, canonical);
  await new Promise<void>((resolve, reject) => {
    ws.once('close', () => resolve());
    ws.once('error', reject);
    ws.end(Buffer.from(content, 'utf8'));
  });
}

export async function searchDirectory(
  sessionId: string,
  basePath: string,
  query: string,
  includeHidden = false,
  maxResults = 150,
  signal?: AbortSignal
): Promise<SearchResultEntry[]> {
  const root = resolvePathForSession(sessionId, basePath);
  const needle = query.trim().toLowerCase();
  const matchesEntry = searchFilter(needle);
  if (!needle) return [];

  const results: SearchResultEntry[] = [];
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  const MAX_DEPTH = 6;
  const MAX_DIRS = 300;
  let visitedDirs = 0;

  while (queue.length > 0 && results.length < maxResults && visitedDirs < MAX_DIRS) {
    if (signal?.aborted) break;
    const { dir, depth } = queue.shift()!;
    visitedDirs++;
    let listing: FileEntry[];
    try {
      listing = (await listDirectory(sessionId, dir)).entries;
    } catch {
      continue;
    }
    if (signal?.aborted) break;

    for (const entry of listing) {
      if (signal?.aborted) break;
      if (!includeHidden && entry.hidden) continue;
      if (matchesEntry(entry)) {
        const rel = entry.path.startsWith(root)
          ? entry.path.slice(root.length).replace(/^[/\\]+/, '')
          : entry.name;
        results.push({ ...entry, relativePath: rel || entry.name });
        if (results.length >= maxResults) break;
      }
      if (entry.kind === 'directory' && depth < MAX_DEPTH) {
        queue.push({ dir: entry.path, depth: depth + 1 });
      }
    }
  }

  return results;
}
