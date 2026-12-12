import path from 'node:path';
import { type Archiver, ZipArchive } from 'archiver';
import type express from 'express';
import { createArchiveEntryStream, listArchiveEntries, previewArchiveEntry } from '../archiveInspector.ts';
import {
  createSessionReadStream,
  listDirectory,
  PREVIEW_LIMITS,
  statPath,
} from '../sessionManager.ts';
import { trackStreamDownloadJob } from '../transferManager.ts';
import { getErrorMessage } from './helpers.ts';

function sanitizeDownloadFilename(name: string): string {
  return name.replace(/[\r\n"\\/]/g, '_') || 'download';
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

export function registerDownloadRoutes(app: express.Express): void {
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
}
