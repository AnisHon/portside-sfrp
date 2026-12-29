export type AuthMethod = 'password' | 'key' | 'agent' | 'auto';

export interface ConnectionProfile {
  group?: string;
  favorite?: boolean;
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  identityFile?: string;
  proxyJump?: string;
  initialPath?: string;
  forwardAgent?: boolean;
  source: 'saved' | 'ssh-config' | 'sandbox';
  hasSavedPassword?: boolean;
  hasSavedPassphrase?: boolean;
  hasSavedPrivateKey?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface ConnectionPayload {
  group?: string;
  favorite?: boolean;
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  password?: string;
  identityFile?: string;
  privateKey?: string;
  passphrase?: string;
  proxyJump?: string;
  initialPath?: string;
  forwardAgent?: boolean;
  saveCredentials?: boolean;
  clearSavedPassword?: boolean;
  clearSavedPassphrase?: boolean;
}

export type SessionStatus = 'connected' | 'disconnected' | 'reconnecting';

export interface SessionInfo {
  sessionId: string;
  type: 'local' | 'sftp';
  label: string;
  host: string;
  port?: number;
  username?: string;
  homeDir: string;
  platform?: string;
  connectedAt: number;
  profileId?: string;
  status?: SessionStatus;
  disconnectedAt?: number;
  disconnectReason?: string;
}

export interface HostKeyChallenge {
  challengeId: string;
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  status: 'unknown' | 'mismatch';
  previousFingerprint?: string;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file' | 'symlink';
  symlinkTarget?: string;
  symlinkIsDir?: boolean;
  size: number;
  mtime: number; // ms epoch
  atime: number; // ms epoch
  mode: number; // full stat mode
  permissions: string; // e.g. rwxr-xr-x
  octal: string; // e.g. 0755
  uid: number;
  gid: number;
  hidden: boolean;
  extension: string;
  mimeType: string;
}

export interface FileProperties extends FileEntry {
  ownerName?: string;
  groupName?: string;
  sha256?: string;
  itemCount?: number;
}

export type ConflictAction = 'merge' | 'overwrite' | 'skip' | 'rename';

export interface TransferConflict {
  directories?: boolean;
  canReplace?: boolean;
  sourcePath: string;
  targetPath: string;
  fileName: string;
  sourceSize: number;
  targetSize: number;
  targetMtime: number;
}

export interface TransferJob {
  id: string;
  kind: 'upload' | 'download' | 'copy' | 'move';
  label: string;
  sourceLabel: string;
  targetLabel: string;
  sourceSessionId?: string;
  targetSessionId?: string;
  sourcePath?: string;
  sourcePaths?: string[];
  targetPath: string;
  status: 'queued' | 'paused' | 'interrupted' | 'running' | 'conflict' | 'completed' | 'failed' | 'cancelled';
  bytesTransferred: number;
  totalBytes: number;
  filesCompleted: number;
  totalFiles: number;
  currentFile?: string;
  speedBps: number;
  etaSeconds: number | null;
  error?: string;
  conflict?: TransferConflict;
  temporaryBytes?: number;
  verifiedFiles?: number;
  resumedBytes?: number;
  retryExpired?: boolean;
  skipped?: number;
  backups?: string[];
  createdAt: number;
  updatedAt: number;
}

export type OpenMode =
  | 'auto'
  | 'markdown'
  | 'code'
  | 'editor'
  | 'image'
  | 'media'
  | 'office'
  | 'pdf'
  | 'archive'
  | 'hex'
  | 'download';

export type LocaleCode = keyof typeof import('../i18n/languages.json');
export type ThemeMode = 'light' | 'dark' | 'system';
export type RowDensity = 'comfortable' | 'compact';
export type DefaultConflictPolicy = 'ask' | Exclude<ConflictAction, 'merge'>;

export type ShortcutActionId =
  | 'quickLook'
  | 'rename'
  | 'newFolder'
  | 'copy'
  | 'cut'
  | 'selectAll'
  | 'delete'
  | 'toggleHidden'
  | 'focusPath'
  | 'focusSearch'
  | 'newTab'
  | 'closeTab'
  | 'toggleSplit'
  | 'refresh'
  | 'properties'
  | 'goBack'
  | 'goForward'
  | 'goUp'
  | 'openSettings'
  | 'openInTerminal';

export type TerminalPlatform = 'linux' | 'darwin' | 'win32';

export type TerminalLaunchStrategy =
  | 'argv'
  | 'macos-terminal-app'
  | 'macos-iterm2';

export interface TerminalProfile {
  id: string;
  name: string;
  platforms: TerminalPlatform[];
  executable: string;
  detectPaths?: string[];
  strategy: TerminalLaunchStrategy;
  sshArgsTemplate: string[];
  localArgsTemplate: string[];
  passCwdOnLocal?: boolean;
  builtin?: boolean;
  priority?: number;
}

export interface TerminalPreferences {
  preferredTerminalId: string;
  customProfiles: TerminalProfile[];
  customCommand?: string;
}

export interface DetectedTerminalInfo {
  profile: TerminalProfile;
  available: boolean;
  resolvedPath?: string;
  isSystemDefault?: boolean;
}

export interface TerminalStatusResponse {
  platform: TerminalPlatform;
  sshAvailable: boolean;
  sshPath?: string;
  systemDefaultId: string | null;
  autoTerminalId: string | null;
  preferredTerminalId: string;
  terminals: DetectedTerminalInfo[];
}

export interface OpenTerminalRequest {
  sessionId: string;
  path: string;
  terminalId?: string;
}

export interface OpenTerminalResponse {
  ok: boolean;
  terminalId: string;
  terminalName: string;
  targetPath: string;
  targetType: 'local' | 'sftp';
  usedFallback?: boolean;
  willPromptPassword?: boolean;
  commandPreview: string;
}

export interface FileOpenPreferences {
  restoreWorkspace?: boolean;
  automaticUpdates?: boolean;
  extensionMap: Record<string, OpenMode>;
  fallbackTextMode: 'code' | 'editor';
  locale?: LocaleCode;
  downloadDirectory?: string;
  askDownloadLocation?: boolean;
  revealAfterDownload?: boolean;
  startSplit?: boolean;
  foldersFirst?: boolean;
  transferConcurrency?: number;
  bandwidthKiB?: number;
  keepaliveSeconds?: number;
  reconnectAttempts?: number;
  serverClockOffset?: number;
  expandTransfers?: boolean;
  mediaVolume?: number;
  theme?: ThemeMode;
  showSandboxServer?: boolean;
  rowDensity?: RowDensity;
  defaultViewMode?: 'list' | 'grid';
  defaultShowHidden?: boolean;
  defaultConflictPolicy?: DefaultConflictPolicy;
  springLoadedDelayMs?: number;
  shortcuts?: Partial<Record<ShortcutActionId, string>>;
  terminal?: TerminalPreferences;
}

export type PreviewPolicy = 'load' | 'confirm' | 'reject';

export interface PreviewResponse {
  kind: 'text' | 'markdown' | 'image' | 'audio' | 'video' | 'office' | 'pdf' | 'archive' | 'binary';
  policy: PreviewPolicy;
  mimeType: string;
  size: number;
  truncated: boolean;
  editable: boolean;
  language?: string;
  content?: string;
  hexPreview?: string;
  office?: import('./office').OfficePreview;
  streamUrl?: string;
  chunked?: boolean;
  loadedBytes?: number;
  nextOffset?: number;
  hasMore?: boolean;
  chunkSize?: number;
  confirmThreshold?: number;
  hardLimit?: number;
  streaming?: boolean;
}

export interface PreviewChunkResponse {
  offset: number;
  nextOffset: number;
  bytesRead: number;
  totalSize: number;
  hasMore: boolean;
  content?: string;
  hexPreview?: string;
}

export type ArchiveInspectMethod =
  | 'zip-range-index'
  | 'remote-stdout-stream'
  | 'stream-parse';

export interface ArchiveEntry {
  path: string;
  name: string;
  kind: 'file' | 'directory' | 'symlink';
  size: number;
  compressedSize?: number;
  mtime?: number;
  compressionMethod?: string;
  encrypted?: boolean;
}

export interface ArchiveListResponse {
  format: string;
  method: ArchiveInspectMethod;
  archiveSize: number;
  totalEntries: number;
  totalUncompressedSize: number;
  truncated: boolean;
  entries: ArchiveEntry[];
}

export interface ArchiveEntryPreviewResponse {
  entryPath: string;
  name: string;
  kind: 'text' | 'markdown' | 'image' | 'binary';
  mimeType: string;
  size: number;
  truncated: boolean;
  language?: string;
  content?: string;
  hexPreview?: string;
  streamUrl?: string;
  method: ArchiveInspectMethod;
}

export interface SearchResultEntry extends FileEntry {
  relativePath: string;
}

export interface SearchJob {
  id: string;
  sessionId: string;
  sessionLabel: string;
  basePath: string;
  query: string;
  includeHidden: boolean;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  dirsScanned: number;
  filesScanned: number;
  matchesFound: number;
  currentDir: string;
  truncated: boolean;
  error?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

export interface SandboxStatus {
  running: boolean;
  host: string;
  port: number;
  username: string;
  fingerprint: string;
  rootDir: string;
  profileId: string;
}

export interface SystemInfo {
  platform: string;
  homedir: string;
  username: string;
  sshAgentAvailable: boolean;
  sshConfigPath: string;
  knownHostsPath: string;
  sshKeys: string[];
  quickPaths: { key?: string; label: string; path: string }[];
}

export type WriteOperation =
  | 'organize'
  | 'delete'
  | 'write'
  | 'create-file'
  | 'mkdir'
  | 'rename'
  | 'chmod'
  | 'copy'
  | 'move'
  | 'upload';

export interface SafetyTargetPreview {
  canonicalPath: string;
  kind: 'file' | 'directory' | 'symlink' | 'new';
  size?: number;
  symlinkTarget?: string;
  blockedReason?: string;
}

export interface SafetyPrepareRequest {
  operation: WriteOperation;
  sessionId: string;
  sourceSessionId?: string;
  paths?: string[];
  parentPath?: string;
  targetDir?: string;
  targetName?: string;
  mode?: string;
  recursive?: boolean;
  uploadCount?: number;
  uploadBytes?: number;
  uploadNames?: string[];
}

export interface SafetyPrepareResponse {
  prepareId: string;
  operation: WriteOperation;
  sessionId: string;
  sessionLabel: string;
  sourceSessionId?: string;
  sourceSessionLabel?: string;
  targets: SafetyTargetPreview[];
  destinationPath?: string;
  requiresDeletePhrase: boolean;
  blocked: boolean;
  blockedReason?: string;
  expiresAt: number;
  mode?: string;
  recursive?: boolean;
  uploadCount?: number;
  uploadBytes?: number;
  uploadNames?: string[];
}

export interface SafetyGrantResponse {
  token: string;
  operation: WriteOperation;
  expiresAt: number;
}

export interface SafetyAuditEntry {
  id: string;
  timestamp: number;
  operation: WriteOperation | 'revoke-all';
  sessionLabel: string;
  paths: string[];
  outcome: 'authorized' | 'completed' | 'blocked' | 'rejected' | 'revoked';
  detail?: string;
}

export interface SafetyStatusResponse {
  locked: boolean;
  activeGrantCount: number;
  activeOperations: {
    id: string;
    operation: WriteOperation;
    sessionLabel: string;
    paths: string[];
    startedAt: number;
  }[];
  recentAudit: SafetyAuditEntry[];
}

export interface DirectorySuggestion {
  name: string;
  path: string;
  isSymlink?: boolean;
}

export interface MediaMetadata {
  kind: 'audio' | 'video' | 'image';
  format?: string;
  mimeType?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number; // seconds
  bitrate?: number; // kbps
  sampleRate?: number; // Hz
  channels?: number;
  bitDepth?: number;
  codec?: string;
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  genre?: string;
  coverDataUrl?: string;
  cameraMake?: string;
  cameraModel?: string;
  lens?: string;
  iso?: number;
  aperture?: string;
  shutterSpeed?: string;
  focalLength?: string;
  dateTaken?: string;
}

export interface BackgroundMediaState {
  sessionId: string;
  entry: FileEntry;
  kind: 'audio' | 'video';
  streamUrl: string;
  metadata?: MediaMetadata | null;
  currentTime: number;
  playing: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  loop: boolean;
}


