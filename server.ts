import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type Archiver, ZipArchive } from 'archiver';
import express from 'express';
import multer from 'multer';
import {
  createArchiveEntryStream,
  listArchiveEntries,
  previewArchiveEntry,
} from './server/archiveInspector.ts';
import { watchDirectorySse } from './server/dirWatcher.ts';
import { extractMediaMetadata } from './server/mediaMetadata.ts';
import {
  getKnownHostsPath,
} from './server/knownHosts.ts';
import {
  claimWriteGrant,
  getSafetyStatus,
  hasValidPendingUploadGrant,
  issueWriteGrant,
  prepareWriteAuthorization,
  releaseWriteGrant,
  revokeAllWriteGrants,
  runWithWriteGrant,
  strictCanonicalMutationPath,
  WriteLockError,
} from './server/safetyLock.ts';
import {
  getSandboxStatus,
  startSandboxSftpServer,
  stopSandboxSftpServer,
} from './server/sandboxSftp.ts';
import {
  cancelSearchJob,
  cancelSearchesForSession,
  clearCompletedSearches,
  getSearchResults,
  listSearches,
  registerSearchSseClient,
  startSearchJob,
} from './server/searchManager.ts';
import {
  chmodPath,
  connectSshSession,
  createDirectory,
  createNewFile,
  createSessionReadStream,
  deletePathRecursive,
  disconnectSession,
  getFileProperties,
  getLocalSessionInfo,
  getSessionInfo,
  getSessionTerminalTarget,
  joinSessionPath,
  listActiveSessions,
  listDirectory,
  listSubdirectories,
  PREVIEW_LIMITS,
  previewFile,
  previewFileChunk,
  reconnectSshSession,
  registerSessionSseClient,
  renamePath,
  resolveHostKeyChallenge,
  saveFileContent,
  searchDirectory,
  statPath,
} from './server/sessionManager.ts';
import {
  getSshConfigPath,
  listAvailableSshKeys,
  parseSshConfig,
} from './server/sshConfigParser.ts';
import { getDefaultTerminalLauncher } from './server/terminalLauncher.ts';
import {
  cancelTransfer,
  clearCompletedTransfers,
  getTransferRetryMeta,
  listTransfers,
  registerTransferSseClient,
  resolveTransferConflict,
  retryTransfer,
  startCopyOrMoveJob,
  startUploadBatchJob,
  trackStreamDownloadJob,
} from './server/transferManager.ts';
import {
  deleteSavedConnection,
  getFileOpenPreferences,
  listSavedConnections,
  saveConnection,
  saveFileOpenPreferences,
} from './server/vault.ts';
import type {
  ConflictAction,
  ConnectionPayload,
  FileOpenPreferences,
  SafetyPrepareRequest,
  SystemInfo,
} from './src/shared/types.ts';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'portside-uploads');
try {
  fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
} catch {
  // Fallback if tmpdir creation is restricted at module load time
}

function safeOsUsername(): string {
  try {
    return os.userInfo().username || process.env.USER || 'user';
  } catch {
    return process.env.USER || process.env.LOGNAME || 'user';
  }
}

const upload = multer({
  dest: UPLOAD_TMP_DIR,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2GB per file
    files: 500,
  },
});

function sanitizeDownloadFilename(name: string): string {
  return name.replace(/[\r\n"\\/]/g, '_') || 'download';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function sendRouteError(res: express.Response, err: unknown, fallbackStatus = 400): void {
  if (err instanceof WriteLockError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  res.status(fallbackStatus).json({ error: getErrorMessage(err) });
}

function extractGrantToken(req: express.Request): string | undefined {
  const fromHeader = req.header('x-portside-write-grant');
  if (fromHeader && fromHeader.trim()) return fromHeader.trim();
  const body = req.body as { grantToken?: unknown } | undefined;
  if (body && typeof body.grantToken === 'string' && body.grantToken.trim()) {
    return body.grantToken.trim();
  }
  return undefined;
}

function requirePendingUploadGrant(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const token = req.header('x-portside-write-grant');
  if (!hasValidPendingUploadGrant(token)) {
    res.status(423).json({
      error: '硬性只读锁已开启：上传文件前必须先获得单次临时授权',
      code: 'WRITE_LOCKED',
    });
    return;
  }
  next();
}

async function appendDirectoryToArchive(
  archive: Archiver,
  sessionId: string,
  dirPath: string,
  archivePrefix: string
): Promise<void> {
  const { entries } = await listDirectory(sessionId, dirPath);
  if (entries.length === 0) {
    archive.append('', { name: `${archivePrefix}/` });
    return;
  }
  for (const entry of entries) {
    const entryArcPath = `${archivePrefix}/${entry.name}`;
    if (entry.kind === 'directory') {
      await appendDirectoryToArchive(archive, sessionId, entry.path, entryArcPath);
    } else if (entry.kind === 'file') {
      const rs = createSessionReadStream(sessionId, entry.path);
      archive.append(rs, { name: entryArcPath });
    }
  }
}

async function bootstrap() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get(['/healthz', '/api/health'], (_req, res) => {
    res.status(200).json({ ok: true });
  });

  // System information & quick local locations
  app.get('/api/system', (_req, res) => {
    const home = getLocalSessionInfo().homeDir;
    const candidates = [
      { key: 'home', label: 'Home', path: home },
      { key: 'desktop', label: 'Desktop', path: path.join(home, 'Desktop') },
      { key: 'documents', label: 'Documents', path: path.join(home, 'Documents') },
      { key: 'downloads', label: 'Downloads', path: path.join(home, 'Downloads') },
      { key: 'tmp', label: 'Temp (/tmp)', path: os.tmpdir() },
      { key: 'root', label: 'Root (/)', path: '/' },
    ];
    const quickPaths = candidates.filter((c) => fs.existsSync(c.path));

    const info: SystemInfo = {
      platform: process.platform,
      homedir: home,
      username: safeOsUsername(),
      sshAgentAvailable: Boolean(process.env.SSH_AUTH_SOCK),
      sshConfigPath: getSshConfigPath(),
      knownHostsPath: getKnownHostsPath(),
      sshKeys: listAvailableSshKeys(),
      quickPaths,
    };
    res.json(info);
  });

  // Embedded local SFTP test server controls
  app.get('/api/sandbox/status', (_req, res) => {
    res.json(getSandboxStatus());
  });

  app.post('/api/sandbox/start', async (_req, res) => {
    try {
      const status = await startSandboxSftpServer();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sandbox/stop', async (_req, res) => {
    try {
      await stopSandboxSftpServer();
      res.json(getSandboxStatus());
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  // Connection profiles (saved + ~/.ssh/config)
  app.get('/api/connections', (_req, res) => {
    try {
      const saved = listSavedConnections();
      const sshConfig = parseSshConfig();
      res.json({ saved, sshConfig });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/connections', (req, res) => {
    try {
      const payload = req.body as ConnectionPayload;
      if (!payload?.host?.trim() || !payload?.username?.trim()) {
        return res.status(400).json({ error: '请填写主机地址和用户名' });
      }
      const saved = saveConnection(payload);
      res.json(saved);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.delete('/api/connections/:id', (req, res) => {
    const ok = deleteSavedConnection(req.params.id);
    if (!ok) return res.status(404).json({ error: '连接配置不存在' });
    res.json({ ok: true });
  });

  // User file-open preferences (persisted in ~/.config/portside-sftp/preferences.json)
  app.get('/api/preferences', (_req, res) => {
    try {
      res.json(getFileOpenPreferences());
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.put('/api/preferences', (req, res) => {
    try {
      const saved = saveFileOpenPreferences(req.body as FileOpenPreferences);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // External system terminal detection & "Open in Terminal" launcher (OpenSSH + local terminal emulator)
  app.get('/api/terminal/status', (_req, res) => {
    try {
      const prefs = getFileOpenPreferences();
      const status = getDefaultTerminalLauncher().detectTerminals(prefs.terminal);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/terminal/open', async (req, res) => {
    try {
      const { sessionId, path: rawPath, terminalId } = req.body as {
        sessionId?: string;
        path?: string;
        terminalId?: string;
      };
      const sid = String(sessionId || 'local').trim();
      const target = getSessionTerminalTarget(sid);
      if (!target) {
        return res.status(404).json({ error: '目标会话不存在，请先重新连接服务器' });
      }

      const sessionInfo = getSessionInfo(sid);
      let targetPath = typeof rawPath === 'string' && rawPath.trim()
        ? rawPath.trim()
        : sessionInfo?.homeDir || '/';

      if (/[\0\r\n]/.test(targetPath)) {
        return res.status(400).json({ error: '目标目录路径包含非法控制字符' });
      }

      if (target.type === 'local') {
        const resolved = path.resolve(targetPath);
        if (!fs.existsSync(resolved)) {
          return res.status(400).json({ error: `本地目录不存在：${resolved}` });
        }
        const st = fs.statSync(resolved);
        targetPath = st.isDirectory() ? resolved : path.dirname(resolved);
      } else {
        // If session is currently connected, resolve file paths to their parent directory
        try {
          const st = await statPath(sid, targetPath);
          if (st && st.kind === 'file') {
            targetPath = path.posix.dirname(st.path);
          } else if (st?.path) {
            targetPath = st.path;
          }
        } catch {
          // Allow launching SSH even if the SFTP channel is currently disconnected
        }
      }

      const prefs = getFileOpenPreferences();
      const overrideId =
        typeof terminalId === 'string' && terminalId.trim() ? terminalId.trim() : undefined;

      const result = await getDefaultTerminalLauncher().launch(
        { target, targetPath },
        prefs.terminal,
        overrideId
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Active sessions & SSH connect / disconnect detection SSE / in-place reconnect / host key verification
  app.get('/api/sessions/events', (_req, res) => {
    registerSessionSseClient(res);
  });

  app.get('/api/sessions', (_req, res) => {
    res.json(listActiveSessions());
  });

  app.post('/api/sessions/connect', async (req, res) => {
    try {
      const payload = req.body as ConnectionPayload;
      const result = await connectSshSession(payload);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sessions/:sessionId/reconnect', async (req, res) => {
    try {
      const result = await reconnectSshSession(req.params.sessionId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sessions/host-key', async (req, res) => {
    try {
      const { challengeId, accept, saveToKnownHosts, replaceExisting } = req.body as {
        challengeId: string;
        accept: boolean;
        saveToKnownHosts?: boolean;
        replaceExisting?: boolean;
      };
      if (!challengeId) return res.status(400).json({ error: '缺少 challengeId' });
      const result = await resolveHostKeyChallenge(
        challengeId,
        Boolean(accept),
        saveToKnownHosts !== false,
        Boolean(replaceExisting)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.delete('/api/sessions/:sessionId', (req, res) => {
    cancelSearchesForSession(req.params.sessionId);
    const ok = disconnectSession(req.params.sessionId);
    res.json({ ok });
  });

  // Hard Read-Only Safety Lock & Single-Use Temporary Authorization
  app.get('/api/safety/status', (_req, res) => {
    res.json(getSafetyStatus());
  });

  app.post('/api/safety/prepare', async (req, res) => {
    try {
      const payload = req.body as SafetyPrepareRequest;
      const prepared = await prepareWriteAuthorization(payload, {
        getSessionLabel: (sid) => getSessionInfo(sid)?.label ?? sid,
        getSessionHomeDir: (sid) => getSessionInfo(sid)?.homeDir,
        statPath,
        joinPath: joinSessionPath,
      });
      res.json(prepared);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/safety/authorize', (req, res) => {
    try {
      const { prepareId, confirmText } = req.body as { prepareId?: string; confirmText?: string };
      if (!prepareId) {
        return res.status(400).json({ error: '缺少 prepareId 参数' });
      }
      const grant = issueWriteGrant(prepareId, confirmText);
      res.json(grant);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/safety/revoke-all', (_req, res) => {
    const revokedCount = revokeAllWriteGrants();
    res.json({ ok: true, revokedCount, status: getSafetyStatus() });
  });

  // Filesystem operations (unified for Local & SFTP sessions)
  app.get('/api/fs/watch', (req, res) => {
    const sessionId = String(req.query.sessionId || 'local');
    const dirPath = String(req.query.path || '/');
    watchDirectorySse(sessionId, dirPath, res);
  });

  app.get('/api/fs/list', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const dirPath = String(req.query.path || '/');
      const result = await listDirectory(sessionId, dirPath);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/subdirs', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const dirPath = String(req.query.path || '/');
      const prefix = typeof req.query.prefix === 'string' ? req.query.prefix : '';
      const rawLimit = Number(req.query.limit || 60);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 120) : 60;
      const result = await listSubdirectories(sessionId, dirPath, prefix, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/media-meta', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const meta = await extractMediaMetadata(sessionId, targetPath);
      res.json(meta);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/properties', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const includeHash = req.query.hash === '1' || req.query.hash === 'true';
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const props = await getFileProperties(sessionId, targetPath, includeHash);
      res.json(props);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/preview', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const rawMode = String(req.query.mode || 'auto');
      const confirmed = req.query.confirmed === '1' || req.query.confirmed === 'true';
      const allowedModes = ['auto', 'markdown', 'code', 'editor', 'image', 'media', 'pdf', 'archive', 'hex'] as const;
      const mode = (allowedModes.includes(rawMode as (typeof allowedModes)[number])
        ? rawMode
        : 'auto') as (typeof allowedModes)[number];
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      const data = await previewFile(sessionId, targetPath, mode, confirmed);
      res.json(data);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/preview-chunk', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const rawMode = String(req.query.mode || 'text');
      const mode: 'text' | 'hex' = rawMode === 'hex' ? 'hex' : 'text';
      const offset = Number(req.query.offset ?? 0);
      const length = req.query.length ? Number(req.query.length) : undefined;
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });
      if (!Number.isFinite(offset) || offset < 0) {
        return res.status(400).json({ error: '无效的字节偏移量' });
      }
      const chunk = await previewFileChunk(sessionId, targetPath, mode, offset, length);
      res.json(chunk);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Zero-extraction streaming / indexed archive preview & single-entry streaming download
  app.get('/api/fs/archive/list', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const archivePath = String(req.query.path || '');
      if (!archivePath) return res.status(400).json({ error: '缺少压缩包路径参数' });
      const data = await listArchiveEntries(sessionId, archivePath);
      res.json(data);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/archive/preview', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const archivePath = String(req.query.path || '');
      const entryPath = String(req.query.entry || '');
      if (!archivePath || !entryPath) {
        return res.status(400).json({ error: '缺少压缩包或成员路径参数' });
      }
      const data = await previewArchiveEntry(sessionId, archivePath, entryPath);
      res.json(data);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/archive/stream', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const archivePath = String(req.query.path || '');
      const entryPath = String(req.query.entry || '');
      const asDownload = req.query.download === '1' || req.query.download === 'true';
      if (!archivePath || !entryPath) {
        return res.status(400).json({ error: '缺少压缩包或成员路径参数' });
      }

      const { stream, name, mimeType, size } = await createArchiveEntryStream(
        sessionId,
        archivePath,
        entryPath
      );
      const safeName = sanitizeDownloadFilename(name);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache');
      if (mimeType.includes('svg') || mimeType.includes('html') || mimeType.includes('xml')) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
      res.setHeader('Content-Type', mimeType || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `${asDownload ? 'attachment' : 'inline'}; filename="${safeName.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
      );
      if (typeof size === 'number' && size >= 0) {
        res.setHeader('Content-Length', String(size));
      }

      stream.once('error', (err) => {
        if (!res.headersSent) res.status(500).json({ error: err.message });
        else res.end();
      });
      res.once('close', () => {
        if (!res.writableEnded) stream.destroy();
      });
      stream.pipe(res);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/fs/stream', async (req, res) => {
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const targetPath = String(req.query.path || '');
      const asDownload = req.query.download === '1' || req.query.download === 'true';
      if (!targetPath) return res.status(400).json({ error: '缺少路径参数' });

      const st = await statPath(sessionId, targetPath);
      if (!st || st.kind === 'directory') {
        return res.status(404).json({ error: '文件不存在或为目录' });
      }

      // Server-side safeguard: reject oversized inline image/PDF rendering (video/audio always stream!)
      if (!asDownload) {
        if (st.mimeType.startsWith('image/') && st.size > PREVIEW_LIMITS.IMAGE_HARD_LIMIT) {
          return res.status(413).json({ error: '图片体积过大，拒绝直接预览，请下载到本地查看' });
        }
        if (st.mimeType === 'application/pdf' && st.size > PREVIEW_LIMITS.PDF_HARD_LIMIT) {
          return res.status(413).json({ error: 'PDF 文件体积过大，拒绝直接预览，请下载到本地查看' });
        }
      }

      const safeName = sanitizeDownloadFilename(st.name);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, no-cache');
      // Prevent active content execution when previewing SVG/HTML/XML
      if (
        st.mimeType.includes('svg') ||
        st.mimeType.includes('html') ||
        st.mimeType.includes('xml')
      ) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
      res.setHeader('Content-Type', st.mimeType || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `${asDownload ? 'attachment' : 'inline'}; filename="${safeName.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
      );

      // Handle HEAD probes without opening SFTP read streams
      if (req.method === 'HEAD') {
        if (st.size >= 0) res.setHeader('Content-Length', String(st.size));
        return res.status(200).end();
      }

      // True HTTP 206 byte-range streaming (supports open-ended, explicit, and suffix ranges for media seeking)
      const rangeHeader = !asDownload ? req.headers.range : undefined;
      if (rangeHeader && st.size > 0) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match || (!match[1] && !match[2])) {
          res.setHeader('Content-Range', `bytes */${st.size}`);
          return res.status(416).end();
        }

        const STREAM_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MB chunk window per open-ended range request
        let start: number;
        let end: number;

        if (!match[1] && match[2]) {
          // Suffix range (e.g. bytes=-65536 for MP4 moov atom at tail)
          const suffixLen = parseInt(match[2], 10);
          if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
            res.setHeader('Content-Range', `bytes */${st.size}`);
            return res.status(416).end();
          }
          start = Math.max(0, st.size - suffixLen);
          end = st.size - 1;
        } else {
          start = parseInt(match[1], 10);
          if (match[2]) {
            end = Math.min(parseInt(match[2], 10), st.size - 1);
          } else {
            // Open-ended range (bytes=start-): cap chunk window for fast SFTP streaming & responsive seeking
            end = Math.min(start + STREAM_WINDOW_BYTES - 1, st.size - 1);
          }
        }

        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= st.size) {
          res.setHeader('Content-Range', `bytes */${st.size}`);
          return res.status(416).end();
        }

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        const rs = createSessionReadStream(sessionId, st.path, { start, end });
        rs.once('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.end();
        });
        res.once('close', () => {
          if (!res.writableEnded) rs.destroy();
        });
        rs.pipe(res);
        return;
      }

      if (st.size >= 0) {
        res.setHeader('Content-Length', String(st.size));
      }

      const tracker = asDownload
        ? trackStreamDownloadJob({
            sourceSessionId: sessionId,
            sourcePath: st.path,
            label: st.name,
            totalBytes: st.size,
          })
        : null;

      const rs = createSessionReadStream(sessionId, st.path);
      rs.on('data', (chunk: Buffer) => tracker?.addBytes(chunk.length));
      rs.once('end', () => tracker?.complete());
      rs.once('error', (err) => {
        tracker?.fail(err.message);
        if (!res.headersSent) res.status(500).json({ error: err.message });
        else res.end();
      });
      res.once('close', () => {
        if (!res.writableEnded) rs.destroy();
      });
      rs.pipe(res);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/fs/download-archive', async (req, res) => {
    try {
      const { sessionId, paths } = req.body as { sessionId: string; paths: string[] };
      if (!sessionId || !Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: '请选择要下载的文件或目录' });
      }

      const baseName =
        paths.length === 1
          ? sanitizeDownloadFilename(path.posix.basename(paths[0]))
          : `portside-bundle-${paths.length}`;
      const zipName = `${baseName}.zip`;

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${zipName.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(zipName)}`
      );

      const tracker = trackStreamDownloadJob({
        sourceSessionId: sessionId,
        sourcePath: paths[0],
        label: zipName,
        totalBytes: 0,
        totalFiles: paths.length,
      });

      const archive = new ZipArchive({ zlib: { level: 5 } });
      archive.on('data', (chunk: Buffer) => tracker.addBytes(chunk.length));
      archive.once('end', () => tracker.complete());
      archive.once('error', (err: Error) => {
        tracker.fail(err.message);
        if (!res.headersSent) res.status(500).json({ error: err.message });
        else res.end();
      });
      archive.pipe(res);

      for (const p of paths) {
        const st = await statPath(sessionId, p);
        if (!st) continue;
        if (st.kind === 'directory') {
          await appendDirectoryToArchive(archive, sessionId, st.path, st.name);
        } else if (st.kind === 'file') {
          const rs = createSessionReadStream(sessionId, st.path);
          archive.append(rs, { name: st.name });
        }
      }

      await archive.finalize();
    } catch (err) {
      if (!res.headersSent) res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/fs/mkdir', async (req, res) => {
    try {
      const { sessionId, parentPath, name } = req.body as {
        sessionId: string;
        parentPath: string;
        name: string;
      };
      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请输入有效的文件夹名称' });
      }
      const canonicalParent = strictCanonicalMutationPath(sessionId, parentPath);
      const target = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, canonicalParent, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'mkdir',
        sessionId,
        expectedPaths: [target],
      });
      await runWithWriteGrant(grant, () => createDirectory(sessionId, target));
      res.json({ ok: true, path: target });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/create-file', async (req, res) => {
    try {
      const { sessionId, parentPath, name, content } = req.body as {
        sessionId: string;
        parentPath: string;
        name: string;
        content?: string;
      };
      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请输入有效的文件名称' });
      }
      const canonicalParent = strictCanonicalMutationPath(sessionId, parentPath);
      const target = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, canonicalParent, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'create-file',
        sessionId,
        expectedPaths: [target],
      });
      await runWithWriteGrant(grant, () => createNewFile(sessionId, target, content ?? ''));
      res.json({ ok: true, path: target });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/write-text', async (req, res) => {
    try {
      const { sessionId, path: targetPath, content } = req.body as {
        sessionId: string;
        path: string;
        content: string;
      };
      if (!targetPath) return res.status(400).json({ error: '缺少文件路径' });
      const canonical = strictCanonicalMutationPath(sessionId, targetPath);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'write',
        sessionId,
        expectedPaths: [canonical],
      });
      await runWithWriteGrant(grant, () => saveFileContent(sessionId, canonical, content ?? ''));
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/rename', async (req, res) => {
    try {
      const { sessionId, oldPath, newName } = req.body as {
        sessionId: string;
        oldPath: string;
        newName: string;
      };
      const cleanName = String(newName || '').trim();
      if (!oldPath || !cleanName || cleanName === '.' || cleanName === '..' || /[\\/]/.test(cleanName)) {
        return res.status(400).json({ error: '请提供有效的新名称' });
      }
      const canonicalOld = strictCanonicalMutationPath(sessionId, oldPath);
      const parentDir = sessionId === 'local' ? path.dirname(canonicalOld) : path.posix.dirname(canonicalOld);
      const nextPath = strictCanonicalMutationPath(sessionId, joinSessionPath(sessionId, parentDir, cleanName));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'rename',
        sessionId,
        expectedPaths: [canonicalOld],
        expectedDestinationPath: nextPath,
      });
      await runWithWriteGrant(grant, () => renamePath(sessionId, canonicalOld, nextPath));
      res.json({ ok: true, path: nextPath });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/delete', async (req, res) => {
    try {
      const { sessionId, paths } = req.body as { sessionId: string; paths: string[] };
      if (!Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: '未选择要删除的项目' });
      }
      const canonicalPaths = paths.map((p) => strictCanonicalMutationPath(sessionId, p));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'delete',
        sessionId,
        expectedPaths: canonicalPaths,
      });
      await runWithWriteGrant(grant, async () => {
        for (const p of canonicalPaths) {
          await deletePathRecursive(sessionId, p);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/fs/chmod', async (req, res) => {
    try {
      const { sessionId, paths, mode, recursive } = req.body as {
        sessionId: string;
        paths: string[];
        mode: string | number;
        recursive?: boolean;
      };
      if (!Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: '未选择要修改权限的项目' });
      }
      const numericMode = typeof mode === 'string' ? parseInt(mode, 8) : mode;
      if (!Number.isInteger(numericMode) || numericMode < 0 || numericMode > 0o7777) {
        return res.status(400).json({ error: '无效的八进制权限值（例如 0755）' });
      }
      const canonicalPaths = paths.map((p) => strictCanonicalMutationPath(sessionId, p));
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'chmod',
        sessionId,
        expectedPaths: canonicalPaths,
      });
      await runWithWriteGrant(grant, async () => {
        for (const p of canonicalPaths) {
          await chmodPath(sessionId, p, numericMode, Boolean(recursive));
        }
      });
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.get('/api/fs/search', async (req, res) => {
    const ac = new AbortController();
    req.on('close', () => ac.abort());
    try {
      const sessionId = String(req.query.sessionId || 'local');
      const basePath = String(req.query.path || '/');
      const query = String(req.query.q || '');
      const includeHidden = req.query.hidden === '1' || req.query.hidden === 'true';
      const results = await searchDirectory(sessionId, basePath, query, includeHidden, 150, ac.signal);
      if (!res.writableEnded) {
        res.json({ results });
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  // Observable, cancellable recursive search jobs (SSE + REST)
  app.get('/api/search/events', (_req, res) => {
    registerSearchSseClient(res);
  });

  app.get('/api/search', (_req, res) => {
    res.json(listSearches());
  });

  app.post('/api/search/start', (req, res) => {
    try {
      const { sessionId, path: basePath, query, includeHidden } = req.body as {
        sessionId: string;
        path: string;
        query: string;
        includeHidden?: boolean;
      };
      if (!query || typeof query !== 'string' || !query.trim()) {
        return res.status(400).json({ error: '请输入搜索关键词' });
      }
      const job = startSearchJob({
        sessionId: String(sessionId || 'local'),
        basePath: String(basePath || '/'),
        query,
        includeHidden: Boolean(includeHidden),
      });
      res.json(job);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/search/:id/cancel', (req, res) => {
    const ok = cancelSearchJob(req.params.id);
    res.json({ ok });
  });

  app.post('/api/search/clear', (_req, res) => {
    clearCompletedSearches();
    res.json({ ok: true });
  });

  app.get('/api/search/:id/results', (req, res) => {
    const data = getSearchResults(req.params.id);
    if (!data) return res.status(404).json({ error: '搜索任务不存在' });
    res.json(data);
  });

  // Transfers: SSE stream, upload, copy/move, conflict resolution, cancel, retry
  app.get('/api/transfers/events', (_req, res) => {
    registerTransferSseClient(res);
  });

  app.get('/api/transfers', (_req, res) => {
    res.json(listTransfers());
  });

  app.post('/api/transfers/copy-move', (req, res) => {
    try {
      const { sourceSessionId, sourcePaths, targetSessionId, targetDir, mode, conflictPolicy } = req.body as {
        sourceSessionId: string;
        sourcePaths: string[];
        targetSessionId: string;
        targetDir: string;
        mode: 'copy' | 'move';
        conflictPolicy?: ConflictAction;
      };
      if (!sourceSessionId || !targetSessionId || !Array.isArray(sourcePaths) || sourcePaths.length === 0) {
        return res.status(400).json({ error: '缺少源或目标传输参数' });
      }
      const op: 'copy' | 'move' = mode === 'move' ? 'move' : 'copy';
      const canonicalSources = sourcePaths.map((p) => strictCanonicalMutationPath(sourceSessionId, p));
      const canonicalTargetDir = strictCanonicalMutationPath(targetSessionId, targetDir);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: op,
        sessionId: targetSessionId,
        sourceSessionId,
        expectedPaths: canonicalSources,
        expectedTargetDir: canonicalTargetDir,
      });
      const job = startCopyOrMoveJob(
        {
          sourceSessionId,
          sourcePaths: canonicalSources,
          targetSessionId,
          targetDir: canonicalTargetDir,
          mode: op,
          conflictPolicy,
        },
        grant
      );
      res.json(job);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/upload', requirePendingUploadGrant, upload.array('files', 500), (req, res) => {
    const uploaded = (req.files as Express.Multer.File[]) || [];
    const cleanupUploaded = () => {
      for (const f of uploaded) {
        fs.promises.unlink(f.path).catch(() => {});
      }
    };
    try {
      const targetSessionId = String(req.body.targetSessionId || 'local');
      const targetDir = String(req.body.targetDir || '');
      const conflictPolicy = req.body.conflictPolicy as ConflictAction | undefined;
      if (uploaded.length === 0) {
        return res.status(400).json({ error: '未接收到上传文件' });
      }

      const canonicalTargetDir = strictCanonicalMutationPath(targetSessionId, targetDir);
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: 'upload',
        sessionId: targetSessionId,
        expectedTargetDir: canonicalTargetDir,
      });

      let relativePaths: string[] = [];
      if (typeof req.body.relativePaths === 'string') {
        try {
          const parsed = JSON.parse(req.body.relativePaths);
          if (Array.isArray(parsed)) relativePaths = parsed;
        } catch {
          relativePaths = [];
        }
      }

      const files = uploaded.map((f, idx) => ({
        tempPath: f.path,
        relativePath: relativePaths[idx] || Buffer.from(f.originalname, 'latin1').toString('utf8'),
        size: f.size,
      }));

      const job = startUploadBatchJob(
        {
          targetSessionId,
          targetDir: canonicalTargetDir,
          files,
          conflictPolicy: conflictPolicy && ['overwrite', 'skip', 'rename'].includes(conflictPolicy) ? conflictPolicy : undefined,
        },
        grant
      );
      res.json(job);
    } catch (err) {
      cleanupUploaded();
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/cancel', (req, res) => {
    const ok = cancelTransfer(req.params.id);
    res.json({ ok });
  });

  app.post('/api/transfers/:id/retry', (req, res) => {
    try {
      const meta = getTransferRetryMeta(req.params.id);
      if (!meta) return res.status(400).json({ error: '该传输任务无法重试' });
      const grant = claimWriteGrant({
        token: extractGrantToken(req),
        expectedOperation: meta.operation,
        sessionId: meta.sessionId,
        sourceSessionId: meta.sourceSessionId,
        expectedPaths: meta.sourcePaths,
        expectedTargetDir: meta.targetDir,
      });
      const ok = retryTransfer(req.params.id, grant);
      if (!ok) {
        releaseWriteGrant(grant, '重试任务未能启动，已立即恢复只读锁定');
        return res.status(400).json({ error: '该传输任务无法重试' });
      }
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/resolve', (req, res) => {
    const { action, applyToAll } = req.body as { action: ConflictAction; applyToAll?: boolean };
    if (!['overwrite', 'skip', 'rename'].includes(action)) {
      return res.status(400).json({ error: '无效的冲突处理动作' });
    }
    const ok = resolveTransferConflict(req.params.id, action, Boolean(applyToAll));
    res.json({ ok });
  });

  app.post('/api/transfers/clear', (_req, res) => {
    clearCompletedTransfers();
    res.json({ ok: true });
  });

  const httpServer = http.createServer(app);

  // Mount Vite middleware in development, static dist in production (with safe fallback if vite devDependencies are omitted)
  const distDir = process.env.PORTSIDE_DIST_DIR || path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isRunningUnderTsx =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    (!isRunningUnderTsx && hasBuiltDist);

  let mountedStatic = false;
  const mountStaticDist = () => {
    if (mountedStatic) return;
    mountedStatic = true;
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).json({ error: 'Frontend build (dist/index.html) not found' });
      }
    });
  };

  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const hmrDisabled = process.env.DISABLE_HMR === 'true';
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: !hmrDisabled,
          ws: { server: httpServer },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (err) {
      if (hasBuiltDist) {
        console.warn('Vite unavailable; falling back to static dist assets:', getErrorMessage(err));
        mountStaticDist();
      } else {
        throw err;
      }
    }
  } else {
    mountStaticDist();
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, HOST, () => {
      httpServer.off('error', reject);
      console.log(`Portside SFTP server running on http://${HOST}:${PORT}`);
      resolve();
    });
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Portside SFTP server:', err);
  process.exit(1);
});
