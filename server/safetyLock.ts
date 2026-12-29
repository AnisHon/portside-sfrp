import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type {
  FileEntry,
  SafetyAuditEntry,
  SafetyGrantResponse,
  SafetyPrepareRequest,
  SafetyPrepareResponse,
  SafetyStatusResponse,
  SafetyTargetPreview,
  WriteOperation,
} from '../src/shared/types.ts';

export class WriteLockError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 423, code = 'WRITE_LOCKED') {
    super(message);
    this.name = 'WriteLockError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface TargetSnapshot {
  canonicalPath: string;
  kind: 'file' | 'directory' | 'symlink' | 'new';
  size?: number;
  mtime?: number;
  symlinkTarget?: string;
}

interface PreparedRequest {
  prepareId: string;
  operation: WriteOperation;
  sessionId: string;
  sessionLabel: string;
  sourceSessionId?: string;
  sourceSessionLabel?: string;
  canonicalPaths: string[];
  snapshots: TargetSnapshot[];
  destinationPath?: string;
  targetDir?: string;
  mode?: string;
  recursive?: boolean;
  blocked: boolean;
  blockedReason?: string;
  createdAt: number;
  expiresAt: number;
}

export interface ActiveWriteGrant {
  id: string;
  token: string;
  operation: WriteOperation;
  sessionId: string;
  sessionLabel: string;
  sourceSessionId?: string;
  canonicalPaths: string[];
  snapshots: TargetSnapshot[];
  destinationPath?: string;
  targetDir?: string;
  createdAt: number;
  expiresAt: number;
  inFlight: boolean;
  revoked: boolean;
  onRevoke?: () => void;
}

const editArtifacts = new WeakMap<ActiveWriteGrant, Set<string>>();

export function editArtifact(sessionId: string, destination: string, backup = false) {
  const grant = assertAuthorizedMutation('write', sessionId, destination);
  const paths = sessionId === 'local' ? path : path.posix;
  const name = backup ? '.portside-backup-' + crypto.randomUUID() : '.portside-' + crypto.randomUUID() + '.part';
  const file = paths.join(paths.dirname(destination), name);
  if (grant.operation === 'write') {
    const files = editArtifacts.get(grant) ?? new Set<string>();
    files.add(file);
    editArtifacts.set(grant, files);
  }
  return file;
}

const activeScopeStorage = new AsyncLocalStorage<ActiveWriteGrant>();
const preparedRequests = new Map<string, PreparedRequest>();
const issuedGrants = new Map<string, ActiveWriteGrant>(); // keyed by token
const auditLog: SafetyAuditEntry[] = [];

const PREPARE_TTL_MS = 60_000;
const GRANT_TTL_MS = 30_000;
const MAX_AUDIT_ENTRIES = 60;

// Critical system root/top-level directories that must NEVER be deleted under any circumstance
const PROTECTED_POSIX_PATHS = new Set([
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/home',
  '/lib',
  '/lib32',
  '/lib64',
  '/libx32',
  '/media',
  '/mnt',
  '/opt',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/srv',
  '/sys',
  '/tmp',
  '/usr',
  '/usr/bin',
  '/usr/lib',
  '/usr/local',
  '/usr/sbin',
  '/var',
  '/var/lib',
  '/var/log',
  '/Users',
  '/System',
  '/Library',
  '/Applications',
  '/Volumes',
  '/private',
  '/private/etc',
  '/private/var',
  '/private/tmp',
]);

function recordAudit(entry: Omit<SafetyAuditEntry, 'id' | 'timestamp'>): void {
  auditLog.unshift({
    id: `aud-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: Date.now(),
    ...entry,
  });
  if (auditLog.length > MAX_AUDIT_ENTRIES) {
    auditLog.length = MAX_AUDIT_ENTRIES;
  }
}

function pruneExpired(): void {
  const now = Date.now();
  for (const [id, prep] of preparedRequests.entries()) {
    if (now > prep.expiresAt) preparedRequests.delete(id);
  }
  for (const [token, grant] of issuedGrants.entries()) {
    if (!grant.inFlight && (grant.revoked || now > grant.expiresAt)) {
      issuedGrants.delete(token);
    }
  }
}

/**
 * Strictly validates and canonicalizes a path for mutating/deleting operations.
 * Unlike browse resolution, this NEVER silently expands empty strings, relative paths,
 * "~", "~/...", or ".." traversal segments.
 */
export function strictCanonicalMutationPath(sessionId: string, rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new WriteLockError('安全拒绝：无效的路径类型', 400, 'INVALID_PATH');
  }
  if (rawPath.length === 0 || rawPath.trim().length === 0) {
    throw new WriteLockError('安全拒绝：路径不能为空', 400, 'EMPTY_PATH');
  }
  if (/[\0\r\n]/.test(rawPath)) {
    throw new WriteLockError('安全拒绝：路径包含非法控制字符', 400, 'INVALID_PATH');
  }

  // Whitespace can be part of a POSIX filename. Never authorize a different sibling.
  // Never allow tilde expansion or shell variable patterns in mutating paths
  if (rawPath === '~' || rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    throw new WriteLockError('安全拒绝：禁止在删除或修改操作中使用未展开的 ~ 路径', 403, 'UNSAFE_PATH');
  }

  // Reject any explicit '..' or '.' segment to prevent traversal confusion
  const rawSegments = rawPath.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.includes('..') || rawSegments.includes('.')) {
    throw new WriteLockError('安全拒绝：禁止包含相对路径段 (. 或 ..)', 403, 'PATH_TRAVERSAL');
  }

  if (sessionId === 'local') {
    if (!path.isAbsolute(rawPath)) {
      throw new WriteLockError(`安全拒绝：仅允许绝对路径 (${rawPath})`, 403, 'NON_ABSOLUTE_PATH');
    }
    const normalized = path.resolve(rawPath);
    return normalized;
  }

  // Remote SFTP is strictly POSIX
  if (!rawPath.startsWith('/')) {
    throw new WriteLockError(`安全拒绝：远程操作仅允许绝对路径 (${rawPath})`, 403, 'NON_ABSOLUTE_PATH');
  }
  const normalized = path.posix.normalize(rawPath);
  // Strip trailing slash except root '/'
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

/**
 * Validates that a path is NOT a protected system root, home directory, ancestor of home,
 * ~/.ssh directory, or application root. Used for delete and destructive move/overwrite.
 */
export function getProtectedDeleteReason(
  sessionId: string,
  canonicalPath: string,
  sessionHomeDir?: string
): string | null {
  const norm = canonicalPath.length > 1 && canonicalPath.endsWith('/')
    ? canonicalPath.slice(0, -1)
    : canonicalPath;

  if (!norm || norm === '/' || norm === '\\' || (sessionId === 'local' && path.parse(norm).root === norm)) {
    return '禁止删除根目录 (/)';
  }

  // Windows drive root check (e.g. C:\ or C:)
  if (/^[A-Za-z]:\\?$/.test(norm)) {
    return `禁止删除磁盘根目录 (${norm})`;
  }

  const posixNorm = norm.replace(/\\/g, '/');
  if (PROTECTED_POSIX_PATHS.has(posixNorm)) {
    return `禁止删除受保护的系统目录 (${norm})`;
  }

  // Protect home directories & all ancestors of home directories + .ssh folders
  const homesToProtect = new Set<string>();
  if (sessionId === 'local') {
    homesToProtect.add(path.resolve(os.homedir()));
    if (process.env.PORTSIDE_LOCAL_HOME?.trim()) {
      homesToProtect.add(path.resolve(process.env.PORTSIDE_LOCAL_HOME.trim()));
    }
    const appCwd = path.resolve(process.cwd());
    if (norm === appCwd) {
      return `禁止删除应用程序工作目录 (${norm})`;
    }
  }
  if (sessionHomeDir) {
    const cleanHome = sessionHomeDir.length > 1 && sessionHomeDir.endsWith('/')
      ? sessionHomeDir.slice(0, -1)
      : sessionHomeDir;
    homesToProtect.add(cleanHome);
  }

  const sep = sessionId === 'local' ? path.sep : '/';
  for (const home of homesToProtect) {
    if (!home || home === '/') continue;
    if (norm === home) {
      return `禁止删除用户主目录 (${home})`;
    }
    // Is norm an ancestor of home? (e.g. /Users or /home/parent)
    if (home.startsWith(norm + sep)) {
      return `禁止删除包含用户主目录的上级目录 (${norm})`;
    }
    const sshDir = sessionId === 'local' ? path.join(home, '.ssh') : path.posix.join(home, '.ssh');
    if (norm === sshDir) {
      return `禁止删除 SSH 密钥目录 (${sshDir})`;
    }
  }

  return null;
}

export function assertSafeToDeletePath(
  sessionId: string,
  rawPath: string,
  sessionHomeDir?: string
): string {
  const canonical = strictCanonicalMutationPath(sessionId, rawPath);
  const reason = getProtectedDeleteReason(sessionId, canonical, sessionHomeDir);
  if (reason) {
    throw new WriteLockError(`硬性安全拦截：${reason}`, 403, 'PROTECTED_PATH');
  }
  return canonical;
}

/**
 * Checks whether a candidate path is strictly authorized by the active grant scope.
 */
function isPathAuthorizedByGrant(
  grant: ActiveWriteGrant,
  operation: WriteOperation,
  sessionId: string,
  canonicalPath: string
): boolean {
  const sep = sessionId === 'local' ? path.sep : '/';

  // Direct exact match
  if (grant.canonicalPaths.includes(canonicalPath)) {
    return true;
  }

  // Destination exact match (e.g. rename destination)
  if (grant.destinationPath && canonicalPath === grant.destinationPath) {
    return true;
  }

  // Recursive child inside an explicitly authorized directory root
  if (operation === 'delete' && grant.operation === 'delete') {
    for (const root of grant.canonicalPaths) {
      if (root !== '/' && canonicalPath.startsWith(root + sep)) {
        return true;
      }
    }
  }

  // Recursive chmod inside authorized roots
  if (operation === 'chmod' && grant.operation === 'chmod') {
    for (const root of grant.canonicalPaths) {
      if (root !== '/' && canonicalPath.startsWith(root + sep)) {
        return true;
      }
    }
  }

  // Transfer jobs (upload / copy / move): allow writing/creating/overwriting strictly inside targetDir
  if (
    (grant.operation === 'upload' || grant.operation === 'copy' || grant.operation === 'move') &&
    grant.targetDir &&
    sessionId === grant.sessionId
  ) {
    const cleanTargetDir = grant.targetDir === '/' ? '/' : grant.targetDir.replace(/[/\\]+$/, '');
    if (cleanTargetDir === '/' ? canonicalPath.startsWith('/') : canonicalPath === cleanTargetDir || canonicalPath.startsWith(cleanTargetDir + sep)) {
      return true;
    }
  }

  // Move job: allow deleting/renaming the explicitly authorized source paths (and children) on sourceSessionId
  if (grant.operation === 'move' && (operation === 'delete' || operation === 'rename')) {
    const allowedSourceSession = grant.sourceSessionId ?? grant.sessionId;
    if (sessionId === allowedSourceSession) {
      for (const root of grant.canonicalPaths) {
        if (canonicalPath === root || (root !== '/' && canonicalPath.startsWith(root + sep))) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * LOW-LEVEL FAIL-CLOSED ENFORCEMENT HOOK.
 * Called inside every mutating primitive in sessionManager.ts.
 * Even if a bug in any route or component calls delete/write/rename/chmod directly,
 * this throws 423 Locked unless executing inside a valid, non-revoked, matching AsyncLocalStorage grant!
 */
export function assertAuthorizedMutation(
  operation: WriteOperation,
  sessionId: string,
  targetPath: string
): ActiveWriteGrant {
  const grant = activeScopeStorage.getStore();
  if (!grant) {
    throw new WriteLockError(
      '硬性只读锁已生效：禁止未经临时授权执行修改或删除操作',
      423,
      'WRITE_LOCKED'
    );
  }
  if (grant.revoked) {
    throw new WriteLockError('临时授权已被撤销，操作已立即终止', 423, 'GRANT_REVOKED');
  }

  const canonical = strictCanonicalMutationPath(sessionId, targetPath);

  if (grant.operation === 'organize' && grant.sessionId === sessionId) {
    if (operation === 'rename' && grant.canonicalPaths.includes(canonical)) return grant;
    const paths = sessionId === 'local' ? path : path.posix;
    if (operation === 'mkdir' && paths.basename(canonical) === '.portside-trash' &&
        grant.canonicalPaths.some((p, i) => i % 2 && paths.dirname(p) === canonical)) return grant;
  }
  const artifacts = editArtifacts.get(grant);
  if (artifacts && grant.sessionId === sessionId && grant.operation === 'write') {
    if (artifacts.has(canonical) && ['write', 'rename', 'delete'].includes(operation)) return grant;
    if (operation === 'rename' && grant.canonicalPaths[0] === canonical) return grant;
  }

  // Verify operation compatibility
  const opCompatible =
    grant.operation === operation ||
    (grant.operation === 'create-file' && operation === 'write') ||
    ((grant.operation === 'upload' || grant.operation === 'copy' || grant.operation === 'move') &&
      (operation === 'write' || operation === 'mkdir' || operation === 'create-file' || operation === 'rename' || operation === 'delete'));

  if (!opCompatible) {
    throw new WriteLockError(
      `授权类型不匹配：当前授权为 ${grant.operation}，拒绝执行 ${operation}`,
      423,
      'GRANT_OP_MISMATCH'
    );
  }

  const sessionAllowed =
    grant.sessionId === sessionId ||
    (grant.operation === 'move' && grant.sourceSessionId === sessionId);

  if (!sessionAllowed) {
    throw new WriteLockError('授权会话不匹配，操作已被拦截', 423, 'GRANT_SESSION_MISMATCH');
  }

  if (!isPathAuthorizedByGrant(grant, operation, sessionId, canonical)) {
    throw new WriteLockError(
      `安全拦截：路径 ${canonical} 不在本次临时授权范围内`,
      423,
      'GRANT_PATH_MISMATCH'
    );
  }

  return grant;
}

export function getActiveWriteGrant(): ActiveWriteGrant | undefined {
  return activeScopeStorage.getStore();
}

export function getDeleteSnapshotForPath(canonicalPath: string): TargetSnapshot | undefined {
  const grant = activeScopeStorage.getStore();
  if (!grant) return undefined;
  return grant.snapshots.find((s) => s.canonicalPath === canonicalPath);
}

/**
 * Step 1: Server-side dry-run preparation before showing the authorization confirmation UI.
 * Inspects exact paths on the target session, detects protected paths, and captures lstat snapshots.
 */
export async function prepareWriteAuthorization(
  req: SafetyPrepareRequest,
  helpers: {
    getSessionLabel: (sessionId: string) => string;
    getSessionHomeDir: (sessionId: string) => string | undefined;
    statPath: (sessionId: string, p: string) => Promise<FileEntry | null>;
    joinPath: (sessionId: string, dir: string, name: string) => string;
  }
): Promise<SafetyPrepareResponse> {
  pruneExpired();

  const sessionId = String(req.sessionId || 'local');
  const sessionLabel = helpers.getSessionLabel(sessionId);
  const homeDir = helpers.getSessionHomeDir(sessionId);
  const sourceSessionId = req.sourceSessionId ? String(req.sourceSessionId) : undefined;
  const sourceSessionLabel = sourceSessionId ? helpers.getSessionLabel(sourceSessionId) : undefined;
  const sourceHomeDir = sourceSessionId ? helpers.getSessionHomeDir(sourceSessionId) : homeDir;

  const targets: SafetyTargetPreview[] = [];
  const snapshots: TargetSnapshot[] = [];
  const canonicalPaths: string[] = [];
  let destinationPath: string | undefined;
  let targetDir: string | undefined;
  let blocked = false;
  let blockedReason: string | undefined;

  const markBlocked = (reason: string) => {
    blocked = true;
    if (!blockedReason) blockedReason = reason;
  };

  try {
    if (req.operation === 'organize') {
      const paths = req.paths ?? [];
      if (!paths.length || paths.length % 2 || paths.length > 2000) throw new Error('无效的批量操作');
      for (const [index, raw] of paths.entries()) {
        const file = strictCanonicalMutationPath(sessionId, raw);
        const reason = getProtectedDeleteReason(sessionId, file, homeDir);
        if (reason) markBlocked(reason);
        const entry = await helpers.statPath(sessionId, file);
        if (index % 2 ? !!entry : !entry) markBlocked('目标已存在或来源不存在：' + file);
        canonicalPaths.push(file);
        targets.push({ canonicalPath: file, kind: entry?.kind ?? 'new', size: entry?.size });
      }
    } else if (req.operation === 'delete') {
      const rawPaths = Array.isArray(req.paths) ? req.paths : [];
      if (rawPaths.length === 0) {
        throw new WriteLockError('未指定要删除的目标路径', 400, 'EMPTY_TARGETS');
      }
      for (const raw of rawPaths) {
        let canonical: string;
        try {
          canonical = strictCanonicalMutationPath(sessionId, raw);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          targets.push({ canonicalPath: String(raw), kind: 'file', blockedReason: msg });
          markBlocked(msg);
          continue;
        }
        const protectedMsg = getProtectedDeleteReason(sessionId, canonical, homeDir);
        const st = await helpers.statPath(sessionId, canonical);
        if (protectedMsg) {
          targets.push({
            canonicalPath: canonical,
            kind: st?.kind ?? 'directory',
            size: st?.size,
            symlinkTarget: st?.symlinkTarget,
            blockedReason: protectedMsg,
          });
          markBlocked(protectedMsg);
          continue;
        }
        if (!st) {
          const notFoundMsg = `目标不存在：${canonical}`;
          targets.push({ canonicalPath: canonical, kind: 'file', blockedReason: notFoundMsg });
          markBlocked(notFoundMsg);
          continue;
        }
        canonicalPaths.push(canonical);
        snapshots.push({
          canonicalPath: canonical,
          kind: st.kind,
          size: st.size,
          mtime: st.mtime,
          symlinkTarget: st.symlinkTarget,
        });
        targets.push({
          canonicalPath: canonical,
          kind: st.kind,
          size: st.size,
          symlinkTarget: st.symlinkTarget,
        });
      }
    } else if (req.operation === 'mkdir' || req.operation === 'create-file') {
      const parent = strictCanonicalMutationPath(sessionId, String(req.parentPath || ''));
      const cleanName = String(req.targetName || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        throw new WriteLockError('无效的文件或文件夹名称', 400, 'INVALID_NAME');
      }
      const full = strictCanonicalMutationPath(sessionId, helpers.joinPath(sessionId, parent, cleanName));
      canonicalPaths.push(full);
      snapshots.push({ canonicalPath: full, kind: 'new' });
      targets.push({ canonicalPath: full, kind: 'new' });
    } else if (req.operation === 'write') {
      const raw = req.paths?.[0] || '';
      const canonical = strictCanonicalMutationPath(sessionId, raw);
      const st = await helpers.statPath(sessionId, canonical);
      canonicalPaths.push(canonical);
      snapshots.push({
        canonicalPath: canonical,
        kind: st?.kind ?? 'file',
        size: st?.size,
        mtime: st?.mtime,
      });
      targets.push({
        canonicalPath: canonical,
        kind: st?.kind ?? 'file',
        size: st?.size,
      });
    } else if (req.operation === 'rename') {
      const rawOld = req.paths?.[0] || '';
      const oldCanonical = strictCanonicalMutationPath(sessionId, rawOld);
      const protectedMsg = getProtectedDeleteReason(sessionId, oldCanonical, homeDir);
      if (protectedMsg) {
        markBlocked(protectedMsg.replace('禁止删除', '禁止重命名'));
      }
      const cleanName = String(req.targetName || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        throw new WriteLockError('无效的新名称', 400, 'INVALID_NAME');
      }
      const parentDir = sessionId === 'local' ? path.dirname(oldCanonical) : path.posix.dirname(oldCanonical);
      const nextCanonical = strictCanonicalMutationPath(
        sessionId,
        helpers.joinPath(sessionId, parentDir, cleanName)
      );
      const st = await helpers.statPath(sessionId, oldCanonical);
      canonicalPaths.push(oldCanonical);
      destinationPath = nextCanonical;
      snapshots.push({
        canonicalPath: oldCanonical,
        kind: st?.kind ?? 'file',
        size: st?.size,
        mtime: st?.mtime,
      });
      targets.push({
        canonicalPath: oldCanonical,
        kind: st?.kind ?? 'file',
        size: st?.size,
        blockedReason: protectedMsg ? protectedMsg.replace('禁止删除', '禁止重命名') : undefined,
      });
    } else if (req.operation === 'chmod') {
      const rawPaths = Array.isArray(req.paths) ? req.paths : [];
      if (rawPaths.length === 0) throw new WriteLockError('未指定要修改权限的路径', 400, 'EMPTY_TARGETS');
      for (const raw of rawPaths) {
        const canonical = strictCanonicalMutationPath(sessionId, raw);
        if (canonical === '/') {
          markBlocked('禁止修改根目录权限');
          targets.push({ canonicalPath: canonical, kind: 'directory', blockedReason: '禁止修改根目录权限' });
          continue;
        }
        const st = await helpers.statPath(sessionId, canonical);
        canonicalPaths.push(canonical);
        snapshots.push({ canonicalPath: canonical, kind: st?.kind ?? 'file', size: st?.size });
        targets.push({ canonicalPath: canonical, kind: st?.kind ?? 'file', size: st?.size });
      }
    } else if (req.operation === 'copy' || req.operation === 'move') {
      const srcSess = sourceSessionId || sessionId;
      const rawPaths = Array.isArray(req.paths) ? req.paths : [];
      if (rawPaths.length === 0) throw new WriteLockError('未指定源路径', 400, 'EMPTY_TARGETS');
      targetDir = strictCanonicalMutationPath(sessionId, String(req.targetDir || ''));
      destinationPath = targetDir;
      for (const raw of rawPaths) {
        const canonical = strictCanonicalMutationPath(srcSess, raw);
        if (req.operation === 'move') {
          const protectedMsg = getProtectedDeleteReason(srcSess, canonical, sourceHomeDir);
          if (protectedMsg) {
            const moveMsg = protectedMsg.replace('禁止删除', '禁止移动');
            markBlocked(moveMsg);
            targets.push({ canonicalPath: canonical, kind: 'directory', blockedReason: moveMsg });
            continue;
          }
        }
        const st = await helpers.statPath(srcSess, canonical);
        canonicalPaths.push(canonical);
        snapshots.push({
          canonicalPath: canonical,
          kind: st?.kind ?? 'file',
          size: st?.size,
          mtime: st?.mtime,
          symlinkTarget: st?.symlinkTarget,
        });
        targets.push({
          canonicalPath: canonical,
          kind: st?.kind ?? 'file',
          size: st?.size,
          symlinkTarget: st?.symlinkTarget,
        });
      }
    } else if (req.operation === 'upload') {
      targetDir = strictCanonicalMutationPath(sessionId, String(req.targetDir || ''));
      destinationPath = targetDir;
      canonicalPaths.push(targetDir);
      snapshots.push({ canonicalPath: targetDir, kind: 'directory' });
      targets.push({ canonicalPath: targetDir, kind: 'directory' });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    markBlocked(msg);
  }

  const prepareId = `prep-${crypto.randomUUID()}`;
  const now = Date.now();
  const expiresAt = now + PREPARE_TTL_MS;

  if (blocked) {
    recordAudit({
      operation: req.operation,
      sessionLabel,
      paths: targets.map((t) => t.canonicalPath),
      outcome: 'blocked',
      detail: blockedReason,
    });
  }

  preparedRequests.set(prepareId, {
    prepareId,
    operation: req.operation,
    sessionId,
    sessionLabel,
    sourceSessionId,
    sourceSessionLabel,
    canonicalPaths,
    snapshots,
    destinationPath,
    targetDir,
    mode: req.mode,
    recursive: req.recursive,
    blocked,
    blockedReason,
    createdAt: now,
    expiresAt,
  });

  return {
    prepareId,
    operation: req.operation,
    sessionId,
    sessionLabel,
    sourceSessionId,
    sourceSessionLabel,
    targets,
    destinationPath,
    requiresDeletePhrase: req.operation === 'delete',
    blocked,
    blockedReason,
    expiresAt,
    mode: req.mode,
    recursive: req.recursive,
    uploadCount: req.uploadCount,
    uploadBytes: req.uploadBytes,
    uploadNames: req.uploadNames,
  };
}

/**
 * Step 2: Issue a single-use, target-bound, short-lived temporary authorization token.
 */
export function issueWriteGrant(prepareId: string, confirmText?: string): SafetyGrantResponse {
  pruneExpired();

  const prep = preparedRequests.get(prepareId);
  if (!prep) {
    throw new WriteLockError('临时授权请求已过期或不存在，请重新发起确认', 400, 'PREPARE_EXPIRED');
  }

  // Always consume the prepareId so it cannot be reused
  preparedRequests.delete(prepareId);

  if (prep.blocked) {
    recordAudit({
      operation: prep.operation,
      sessionLabel: prep.sessionLabel,
      paths: prep.canonicalPaths,
      outcome: 'blocked',
      detail: prep.blockedReason,
    });
    throw new WriteLockError(prep.blockedReason || '安全策略已拦截该操作', 403, 'OPERATION_BLOCKED');
  }

  if (prep.operation === 'delete') {
    if ((confirmText || '').trim() !== 'DELETE') {
      throw new WriteLockError('删除操作必须准确输入 DELETE 以完成临时授权', 400, 'CONFIRM_PHRASE_REQUIRED');
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + GRANT_TTL_MS;

  const grant: ActiveWriteGrant = {
    id: `grant-${crypto.randomUUID().slice(0, 8)}`,
    token,
    operation: prep.operation,
    sessionId: prep.sessionId,
    sessionLabel: prep.sessionLabel,
    sourceSessionId: prep.sourceSessionId,
    canonicalPaths: [...prep.canonicalPaths],
    snapshots: [...prep.snapshots],
    destinationPath: prep.destinationPath,
    targetDir: prep.targetDir,
    createdAt: now,
    expiresAt,
    inFlight: false,
    revoked: false,
  };

  issuedGrants.set(token, grant);
  recordAudit({
    operation: grant.operation,
    sessionLabel: grant.sessionLabel,
    paths: grant.canonicalPaths,
    outcome: 'authorized',
  });

  return {
    token,
    operation: grant.operation,
    expiresAt,
  };
}

/**
 * Validates and claims a single-use grant token for execution.
 * Once claimed, the token cannot be claimed again by any concurrent or subsequent request.
 */
export function claimWriteGrant(params: {
  token: string | undefined;
  expectedOperation: WriteOperation;
  sessionId: string;
  sourceSessionId?: string;
  expectedPaths?: string[];
  expectedTargetDir?: string;
  expectedDestinationPath?: string;
}): ActiveWriteGrant {
  pruneExpired();

  const token = params.token?.trim();
  if (!token) {
    recordAudit({
      operation: params.expectedOperation,
      sessionLabel: params.sessionId,
      paths: params.expectedPaths || (params.expectedTargetDir ? [params.expectedTargetDir] : []),
      outcome: 'rejected',
      detail: '缺少临时授权令牌（只读锁拦截）',
    });
    throw new WriteLockError(
      '硬性只读锁已开启：请先完成临时授权后再执行修改或删除操作',
      423,
      'WRITE_LOCKED'
    );
  }

  const grant = issuedGrants.get(token);
  if (!grant || grant.revoked) {
    throw new WriteLockError('临时授权令牌无效或已失效，请重新授权', 423, 'INVALID_GRANT');
  }
  if (grant.inFlight) {
    throw new WriteLockError('该单次临时授权令牌已被使用', 423, 'GRANT_ALREADY_USED');
  }
  if (Date.now() > grant.expiresAt) {
    issuedGrants.delete(token);
    throw new WriteLockError('临时授权已超时自动重新锁定，请重新授权', 423, 'GRANT_EXPIRED');
  }
  if (grant.operation !== params.expectedOperation) {
    throw new WriteLockError('临时授权操作类型不匹配', 423, 'GRANT_OP_MISMATCH');
  }
  if (grant.sessionId !== params.sessionId) {
    throw new WriteLockError('临时授权目标会话不匹配', 423, 'GRANT_SESSION_MISMATCH');
  }
  if (params.sourceSessionId && grant.sourceSessionId && grant.sourceSessionId !== params.sourceSessionId) {
    throw new WriteLockError('临时授权源会话不匹配', 423, 'GRANT_SOURCE_MISMATCH');
  }

  // Strictly verify 1-to-1 path match so a grant for file A can NEVER mutate/delete file B
  if (params.expectedPaths) {
    const pathSession =
      (params.expectedOperation === 'copy' || params.expectedOperation === 'move') && params.sourceSessionId
        ? params.sourceSessionId
        : params.sessionId;
    const canonicalIncoming = params.expectedPaths.map((p) =>
      strictCanonicalMutationPath(pathSession, p)
    );
    if (
      canonicalIncoming.length !== grant.canonicalPaths.length ||
      canonicalIncoming.some((p, idx) => p !== grant.canonicalPaths[idx])
    ) {
      recordAudit({
        operation: params.expectedOperation,
        sessionLabel: grant.sessionLabel,
        paths: canonicalIncoming,
        outcome: 'rejected',
        detail: '请求路径与授权路径不一致，已拦截',
      });
      throw new WriteLockError('安全拦截：实际请求路径与临时授权路径不一致', 423, 'GRANT_PATH_MISMATCH');
    }
  }

  if (params.expectedTargetDir) {
    const incomingDir = strictCanonicalMutationPath(params.sessionId, params.expectedTargetDir);
    if (grant.targetDir !== incomingDir) {
      throw new WriteLockError('安全拦截：目标目录与临时授权目录不一致', 423, 'GRANT_DIR_MISMATCH');
    }
  }

  if (params.expectedDestinationPath) {
    const incomingDest = strictCanonicalMutationPath(params.sessionId, params.expectedDestinationPath);
    if (grant.destinationPath !== incomingDest) {
      throw new WriteLockError('安全拦截：目标重命名路径与临时授权不一致', 423, 'GRANT_DEST_MISMATCH');
    }
  }

  grant.inFlight = true;
  return grant;
}

export function releaseWriteGrant(grant: ActiveWriteGrant, detail?: string): void {
  grant.inFlight = false;
  grant.revoked = true;
  issuedGrants.delete(grant.token);
  recordAudit({
    operation: grant.operation,
    sessionLabel: grant.sessionLabel,
    paths: grant.canonicalPaths,
    outcome: detail ? 'revoked' : 'completed',
    detail: detail || '操作结束，已立即恢复只读锁定',
  });
}

/**
 * Executes a synchronous/async operation inside the scoped write grant and
 * IMMEDIATELY revokes & relocks in `finally` regardless of success or failure.
 */
export async function runWithWriteGrant<T>(
  grant: ActiveWriteGrant,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await activeScopeStorage.run(grant, fn);
  } finally {
    releaseWriteGrant(grant);
  }
}

/**
 * Runs a long-lived background job (upload/copy/move) inside a scoped grant
 * and immediately relocks when the job finishes, fails, or is cancelled.
 */
export function bindJobToWriteGrant(
  grant: ActiveWriteGrant,
  onRevoke: () => void
): {
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  release: (detail?: string) => void;
} {
  grant.onRevoke = onRevoke;
  let released = false;
  return {
    run: <T>(fn: () => Promise<T>) => activeScopeStorage.run(grant, fn),
    release: (detail?: string) => {
      if (released) return;
      released = true;
      releaseWriteGrant(grant, detail);
    },
  };
}

/**
 * Peek token validity BEFORE multer buffers uploaded files to disk.
 */
export function hasValidPendingUploadGrant(token: string | undefined): boolean {
  pruneExpired();
  if (!token) return false;
  const grant = issuedGrants.get(token.trim());
  if (!grant || grant.revoked || grant.inFlight) return false;
  if (Date.now() > grant.expiresAt) return false;
  return grant.operation === 'upload';
}

/**
 * Emergency panic-lock: immediately revokes all active & pending grants and aborts in-flight jobs.
 */
export function revokeAllWriteGrants(): number {
  let count = 0;
  preparedRequests.clear();
  for (const grant of issuedGrants.values()) {
    count++;
    grant.revoked = true;
    grant.inFlight = false;
    try {
      grant.onRevoke?.();
    } catch {
      // Ignore abort callback errors
    }
  }
  issuedGrants.clear();
  recordAudit({
    operation: 'revoke-all',
    sessionLabel: 'All Sessions',
    paths: [],
    outcome: 'revoked',
    detail: `手动立即锁定，已撤销 ${count} 个授权`,
  });
  return count;
}

export function getSafetyStatus(): SafetyStatusResponse {
  pruneExpired();
  const active = Array.from(issuedGrants.values()).filter((g) => !g.revoked);
  return {
    locked: active.length === 0,
    activeGrantCount: active.length,
    activeOperations: active.map((g) => ({
      id: g.id,
      operation: g.operation,
      sessionLabel: g.sessionLabel,
      paths: g.canonicalPaths,
      startedAt: g.createdAt,
    })),
    recentAudit: auditLog.slice(0, 25),
  };
}
