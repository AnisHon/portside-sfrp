import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import zlib from 'node:zlib';
import type {
  ArchiveEntry,
  ArchiveEntryPreviewResponse,
  ArchiveInspectMethod,
  ArchiveListResponse,
} from '../src/shared/types.ts';
import {
  createSessionReadStream,
  execRemoteCommand,
  execRemoteCommandStream,
  formatHexPreview,
  isRemoteSessionConnected,
  LOCAL_SESSION_ID,
  posixShellQuote,
  readByteRange,
  resolveFileMimeAndLang,
  statPath,
} from './sessionManager.ts';

const MAX_LIST_ENTRIES = 10_000;
const MAX_ZIP_CD_BYTES = 24 * 1024 * 1024; // 24 MB safety cap for Central Directory
const MAX_PREVIEW_TEXT_BYTES = 512 * 1024; // 512 KB for inline text/code/md preview inside archive
const MAX_PREVIEW_HEX_BYTES = 16 * 1024; // 16 KB for hex preview inside archive
const MAX_PREVIEW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB for inline image preview inside archive
const MAX_STREAM_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MB zip-bomb safety cap for single-file streaming

type ArchiveFormat = 'zip' | 'tar' | 'tar.gz' | 'tar.bz2' | 'tar.xz' | '7z' | 'rar';

interface ZipEntryMeta extends ArchiveEntry {
  rawName: string;
  compressionCode: number;
  localHeaderOffset: number;
  compressedSize: number;
}

function detectArchiveFormat(filename: string): ArchiveFormat | null {
  const lower = filename.toLowerCase();
  if (
    lower.endsWith('.zip') ||
    lower.endsWith('.jar') ||
    lower.endsWith('.whl') ||
    lower.endsWith('.apk') ||
    lower.endsWith('.epub')
  ) {
    return 'zip';
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tar.gz';
  if (lower.endsWith('.tar.bz2') || lower.endsWith('.tbz2') || lower.endsWith('.tbz')) return 'tar.bz2';
  if (lower.endsWith('.tar.xz') || lower.endsWith('.txz')) return 'tar.xz';
  if (lower.endsWith('.tar')) return 'tar';
  if (lower.endsWith('.7z')) return '7z';
  if (lower.endsWith('.rar')) return 'rar';
  return null;
}

function normalizeMemberPath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  return cleaned;
}

function assertSafeMemberQuery(memberPath: string): string {
  if (!memberPath || /[\0\r\n]/.test(memberPath)) {
    throw new Error('无效的压缩包成员路径');
  }
  const normalized = normalizeMemberPath(memberPath);
  if (!normalized || normalized.split('/').some((seg) => seg === '..')) {
    throw new Error('非法的压缩包成员路径');
  }
  return normalized;
}

function dosDateTimeToMs(dosTime: number, dosDate: number): number | undefined {
  if (!dosDate) return undefined;
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  const month = ((dosDate >> 5) & 0x0f) - 1;
  const day = dosDate & 0x1f;
  const hours = (dosTime >> 11) & 0x1f;
  const minutes = (dosTime >> 5) & 0x3f;
  const seconds = (dosTime & 0x1f) * 2;
  const ms = Date.UTC(year, Math.max(0, month), Math.max(1, day), hours, minutes, seconds);
  return Number.isFinite(ms) ? ms : undefined;
}

function zipCompressionLabel(method: number): string {
  switch (method) {
    case 0:
      return 'Store';
    case 8:
      return 'Deflate';
    case 9:
      return 'Deflate64';
    case 12:
      return 'BZIP2';
    case 14:
      return 'LZMA';
    case 93:
      return 'Zstd';
    default:
      return `Method ${method}`;
  }
}

/**
 * Pure random-access ZIP Central Directory parser (supports ZIP64).
 * Reads ONLY the tail EOCD (<= 66 KB) and the Central Directory byte range.
 * Zero full download, zero temporary files!
 */
async function readZipDirectory(
  sessionId: string,
  archivePath: string,
  archiveSize: number
): Promise<{ entries: ZipEntryMeta[]; truncated: boolean }> {
  if (archiveSize < 22) {
    throw new Error('无效或已损坏的 ZIP 压缩包');
  }

  const tailLen = Math.min(archiveSize, 65557);
  const tailOffset = archiveSize - tailLen;
  const tail = await readByteRange(sessionId, archivePath, tailOffset, tailLen, archiveSize);

  // Locate EOCD signature 0x06054b50 from tail backwards
  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (
      tail[i] === 0x50 &&
      tail[i + 1] === 0x4b &&
      tail[i + 2] === 0x05 &&
      tail[i + 3] === 0x06
    ) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= tail.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new Error('未找到 ZIP 中央目录结束标记 (EOCD)，文件可能不是有效的 ZIP 归档');
  }

  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);
  let totalEntries = tail.readUInt16LE(eocdPos + 10);

  // Check for ZIP64 EOCD Locator (20 bytes right before EOCD, sig 0x07064b50)
  if (
    (cdSize === 0xffffffff || cdOffset === 0xffffffff || totalEntries === 0xffff) &&
    eocdPos >= 20
  ) {
    const locPos = eocdPos - 20;
    if (tail.readUInt32LE(locPos) === 0x07064b50) {
      const zip64EocdOffset = Number(tail.readBigUInt64LE(locPos + 8));
      if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= archiveSize) {
        const z64 = await readByteRange(sessionId, archivePath, zip64EocdOffset, 56, archiveSize);
        if (z64.length >= 56 && z64.readUInt32LE(0) === 0x06064b50) {
          totalEntries = Number(z64.readBigUInt64LE(32));
          cdSize = Number(z64.readBigUInt64LE(40));
          cdOffset = Number(z64.readBigUInt64LE(48));
        }
      }
    }
  }

  if (cdOffset < 0 || cdOffset >= archiveSize || cdSize < 0) {
    throw new Error('ZIP 中央目录偏移量无效');
  }

  const readLen = Math.min(cdSize, MAX_ZIP_CD_BYTES, archiveSize - cdOffset);
  const cdBuf = await readByteRange(sessionId, archivePath, cdOffset, readLen, archiveSize);

  const entries: ZipEntryMeta[] = [];
  let cursor = 0;
  let truncated = readLen < cdSize;

  while (cursor + 46 <= cdBuf.length) {
    if (cdBuf.readUInt32LE(cursor) !== 0x02014b50) break;

    const flags = cdBuf.readUInt16LE(cursor + 8);
    const compressionCode = cdBuf.readUInt16LE(cursor + 10);
    const dosTime = cdBuf.readUInt16LE(cursor + 12);
    const dosDate = cdBuf.readUInt16LE(cursor + 14);
    let compressedSize = cdBuf.readUInt32LE(cursor + 20);
    let uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
    const nameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const extAttrs = cdBuf.readUInt32LE(cursor + 38);
    let localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const nextCursor = extraStart + extraLen + commentLen;
    if (nextCursor > cdBuf.length) break;

    const isUtf8 = Boolean(flags & 0x0800);
    const rawName = cdBuf.subarray(nameStart, extraStart).toString(isUtf8 ? 'utf8' : 'latin1');

    // Parse ZIP64 extra field (header ID 0x0001) if needed
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ex = extraStart;
      const exEnd = extraStart + extraLen;
      while (ex + 4 <= exEnd) {
        const headerId = cdBuf.readUInt16LE(ex);
        const dataSize = cdBuf.readUInt16LE(ex + 2);
        ex += 4;
        if (headerId === 0x0001 && ex + dataSize <= exEnd) {
          let p = ex;
          if (uncompressedSize === 0xffffffff && p + 8 <= ex + dataSize) {
            uncompressedSize = Number(cdBuf.readBigUInt64LE(p));
            p += 8;
          }
          if (compressedSize === 0xffffffff && p + 8 <= ex + dataSize) {
            compressedSize = Number(cdBuf.readBigUInt64LE(p));
            p += 8;
          }
          if (localHeaderOffset === 0xffffffff && p + 8 <= ex + dataSize) {
            localHeaderOffset = Number(cdBuf.readBigUInt64LE(p));
          }
          break;
        }
        ex += dataSize;
      }
    }

    const unixMode = (extAttrs >>> 16) & 0o170000;
    const isSymlink = unixMode === 0o120000;
    const isDir = rawName.endsWith('/') || unixMode === 0o040000;
    const normalized = normalizeMemberPath(rawName);

    if (normalized) {
      entries.push({
        rawName,
        path: normalized,
        name: path.posix.basename(normalized),
        kind: isSymlink ? 'symlink' : isDir ? 'directory' : 'file',
        size: isDir ? 0 : uncompressedSize,
        compressedSize: isDir ? 0 : compressedSize,
        mtime: dosDateTimeToMs(dosTime, dosDate),
        compressionMethod: zipCompressionLabel(compressionCode),
        compressionCode,
        localHeaderOffset,
        encrypted: Boolean(flags & 0x0001),
      });
    }

    cursor = nextCursor;
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
  }

  return { entries, truncated };
}

async function openZipEntryStream(
  sessionId: string,
  archivePath: string,
  archiveSize: number,
  target: ZipEntryMeta
): Promise<Readable> {
  if (target.encrypted) {
    throw new Error('该压缩包条目已加密，暂不支持直接预览');
  }
  if (target.compressionCode !== 0 && target.compressionCode !== 8) {
    throw new Error(`暂不支持该 ZIP 压缩算法 (${target.compressionMethod})`);
  }

  const lfh = await readByteRange(sessionId, archivePath, target.localHeaderOffset, 30, archiveSize);
  if (lfh.length < 30 || lfh.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('ZIP 本地文件头损坏或无法读取');
  }
  const nameLen = lfh.readUInt16LE(26);
  const extraLen = lfh.readUInt16LE(28);
  const dataStart = target.localHeaderOffset + 30 + nameLen + extraLen;

  if (target.compressedSize === 0) {
    const empty = new PassThrough();
    empty.end();
    return empty;
  }

  const dataEnd = Math.min(archiveSize - 1, dataStart + target.compressedSize - 1);
  const rawStream = createSessionReadStream(sessionId, archivePath, {
    start: dataStart,
    end: dataEnd,
  });

  if (target.compressionCode === 0) {
    return rawStream;
  }

  const inflater = zlib.createInflateRaw();
  rawStream.on('error', (err) => inflater.destroy(err));
  rawStream.pipe(inflater);
  return inflater;
}

/**
 * Pure Node.js streaming USTAR/PAX tar parser (supports .tar and .tar.gz/.tgz).
 * Zero temp files on disk! When targetMember is given, stops reading the stream
 * immediately once the target member's bytes are captured!
 */
function parseOctalField(buf: Buffer, start: number, len: number): number {
  const str = buf.subarray(start, start + len).toString('ascii').replace(/\0.*$/, '').trim();
  if (!str) return 0;
  const val = parseInt(str, 8);
  return Number.isFinite(val) ? val : 0;
}

function parsePaxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const spaceIdx = data.indexOf(0x20, offset);
    if (spaceIdx < 0) break;
    const len = parseInt(data.subarray(offset, spaceIdx).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= 0 || offset + len > data.length) break;
    const record = data.subarray(spaceIdx + 1, offset + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) {
      out[record.slice(0, eq)] = record.slice(eq + 1);
    }
    offset += len;
  }
  return out;
}

async function scanTarStream(params: {
  sessionId: string;
  archivePath: string;
  gzipped: boolean;
  targetMember?: string;
  maxCaptureBytes?: number;
}): Promise<{
  entries: ArchiveEntry[];
  truncated: boolean;
  captured?: { entry: ArchiveEntry; buffer: Buffer; truncated: boolean };
}> {
  const rawStream = createSessionReadStream(params.sessionId, params.archivePath);
  const inputStream: Readable = params.gzipped ? rawStream.pipe(zlib.createGunzip()) : rawStream;
  if (params.gzipped) {
    rawStream.on('error', (err) => inputStream.destroy(err));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const entries: ArchiveEntry[] = [];
    let truncated = false;
    let captured: { entry: ArchiveEntry; buffer: Buffer; truncated: boolean } | undefined;

    let pendingChunks: Buffer[] = [];
    let pendingLen = 0;
    let state: 'header' | 'data' | 'skip' = 'header';
    let remainingData = 0;
    let remainingPad = 0;

    let paxPath: string | undefined;
    let paxSize: number | undefined;
    let gnuLongName: string | undefined;
    let captureKind: 'none' | 'pax' | 'longname' | 'target' = 'none';
    let captureBufs: Buffer[] = [];
    let captureLen = 0;
    let captureTargetEntry: ArchiveEntry | null = null;
    let captureTruncated = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        rawStream.destroy();
      } catch {
        // Ignore
      }
      try {
        inputStream.destroy();
      } catch {
        // Ignore
      }
      if (err) reject(err);
      else resolve({ entries, truncated, captured });
    };

    const takeBytes = (n: number): Buffer => {
      if (pendingChunks.length === 1 && pendingChunks[0].length === n) {
        const out = pendingChunks[0];
        pendingChunks = [];
        pendingLen = 0;
        return out;
      }
      const combined = Buffer.concat(pendingChunks, pendingLen);
      const out = combined.subarray(0, n);
      const rest = combined.subarray(n);
      pendingChunks = rest.length > 0 ? [rest] : [];
      pendingLen = rest.length;
      return out;
    };

    const processPending = () => {
      while (!settled) {
        if (state === 'header') {
          if (pendingLen < 512) return;
          const hdr = takeBytes(512);
          // All-zero block marks end of tar archive
          let allZero = true;
          for (let i = 0; i < 512; i++) {
            if (hdr[i] !== 0) {
              allZero = false;
              break;
            }
          }
          if (allZero) {
            finish();
            return;
          }

          const rawNameField = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
          const prefixField = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
          const typeFlag = String.fromCharCode(hdr[156] || 0);
          let size = parseOctalField(hdr, 124, 12);
          const mtimeSec = parseOctalField(hdr, 136, 12);

          if (paxSize !== undefined) {
            size = paxSize;
          }

          const paddedSize = Math.ceil(size / 512) * 512;
          remainingData = size;
          remainingPad = paddedSize - size;

          if (typeFlag === 'x' || typeFlag === 'g') {
            captureKind = 'pax';
            captureBufs = [];
            captureLen = 0;
            state = remainingData > 0 ? 'data' : 'skip';
            continue;
          }
          if (typeFlag === 'L') {
            captureKind = 'longname';
            captureBufs = [];
            captureLen = 0;
            state = remainingData > 0 ? 'data' : 'skip';
            continue;
          }

          const combinedName =
            paxPath ??
            gnuLongName ??
            (prefixField ? `${prefixField}/${rawNameField}` : rawNameField);
          paxPath = undefined;
          paxSize = undefined;
          gnuLongName = undefined;

          const normalized = normalizeMemberPath(combinedName);
          const isDir = typeFlag === '5' || combinedName.endsWith('/');
          const isSymlink = typeFlag === '2' || typeFlag === '1';

          if (normalized) {
            const item: ArchiveEntry = {
              path: normalized,
              name: path.posix.basename(normalized),
              kind: isSymlink ? 'symlink' : isDir ? 'directory' : 'file',
              size: isDir ? 0 : size,
              mtime: mtimeSec > 0 ? mtimeSec * 1000 : undefined,
              compressionMethod: params.gzipped ? 'Gzip' : 'Tar',
            };

            if (params.targetMember) {
              if (normalized === params.targetMember) {
                captureKind = 'target';
                captureTargetEntry = item;
                captureBufs = [];
                captureLen = 0;
                captureTruncated = false;
                if (remainingData === 0) {
                  captured = { entry: item, buffer: Buffer.alloc(0), truncated: false };
                  finish();
                  return;
                }
                state = 'data';
                continue;
              }
            } else {
              entries.push(item);
              if (entries.length >= MAX_LIST_ENTRIES) {
                truncated = true;
                finish();
                return;
              }
            }
          }

          captureKind = 'none';
          state = remainingData > 0 ? 'data' : remainingPad > 0 ? 'skip' : 'header';
        } else if (state === 'data') {
          if (pendingLen === 0) return;
          const step = Math.min(pendingLen, remainingData);
          const slice = takeBytes(step);
          remainingData -= step;

          if (captureKind === 'pax' || captureKind === 'longname') {
            if (captureLen < 256 * 1024) {
              captureBufs.push(slice);
              captureLen += slice.length;
            }
          } else if (captureKind === 'target') {
            const capLimit = params.maxCaptureBytes ?? MAX_PREVIEW_TEXT_BYTES;
            if (captureLen < capLimit) {
              const room = capLimit - captureLen;
              if (slice.length <= room) {
                captureBufs.push(slice);
                captureLen += slice.length;
              } else {
                captureBufs.push(slice.subarray(0, room));
                captureLen += room;
                captureTruncated = true;
                // Early exit: we already captured up to maxCaptureBytes!
                captured = {
                  entry: captureTargetEntry!,
                  buffer: Buffer.concat(captureBufs, captureLen),
                  truncated: true,
                };
                finish();
                return;
              }
            } else {
              captureTruncated = true;
            }
          }

          if (remainingData === 0) {
            if (captureKind === 'pax') {
              const rec = parsePaxRecords(Buffer.concat(captureBufs, captureLen));
              if (rec.path) paxPath = rec.path;
              if (rec.size) {
                const parsed = parseInt(rec.size, 10);
                if (Number.isFinite(parsed) && parsed >= 0) paxSize = parsed;
              }
            } else if (captureKind === 'longname') {
              gnuLongName = Buffer.concat(captureBufs, captureLen).toString('utf8').replace(/\0.*$/, '');
            } else if (captureKind === 'target' && captureTargetEntry) {
              captured = {
                entry: captureTargetEntry,
                buffer: Buffer.concat(captureBufs, captureLen),
                truncated: captureTruncated,
              };
              finish();
              return;
            }
            captureKind = 'none';
            captureBufs = [];
            captureLen = 0;
            state = remainingPad > 0 ? 'skip' : 'header';
          }
        } else if (state === 'skip') {
          if (pendingLen === 0) return;
          const step = Math.min(pendingLen, remainingPad);
          takeBytes(step);
          remainingPad -= step;
          if (remainingPad === 0) {
            state = 'header';
          }
        }
      }
    };

    inputStream.on('data', (chunk: Buffer) => {
      if (settled) return;
      pendingChunks.push(chunk);
      pendingLen += chunk.length;
      processPending();
    });
    inputStream.once('end', () => finish());
    inputStream.once('error', (err) => finish(err));
  });
}

function parseTarVerboseListing(stdout: string, compressionMethod: string): { entries: ArchiveEntry[]; truncated: boolean } {
  const lines = stdout.split(/\r?\n/);
  const entries: ArchiveEntry[] = [];
  let truncated = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Standard GNU/BSD `tar -tvf` line:
    // drwxr-xr-x user/group 0 2026-01-01 12:00 path/to/file
    // -rw-r--r-- 0 user group 1234 Jan 1 12:00 path/to/file
    const mGnu = /^([dlcbps-])[\w@+.-]{9,}\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+(.+)$/.exec(trimmed);
    let typeChar = '-';
    let size = 0;
    let mtime: number | undefined;
    let rawPath = '';

    if (mGnu) {
      typeChar = mGnu[1];
      size = parseInt(mGnu[2], 10) || 0;
      const parsedDate = Date.parse(mGnu[3].replace(' ', 'T') + 'Z');
      if (Number.isFinite(parsedDate)) mtime = parsedDate;
      rawPath = mGnu[4];
    } else {
      // Fallback: BSD tar format
      const mBsd = /^([dlcbps-])[\w@+.-]{9,}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\w+\s+\d+\s+[\d:]+\s+(.+)$/.exec(trimmed);
      if (mBsd) {
        typeChar = mBsd[1];
        size = parseInt(mBsd[2], 10) || 0;
        rawPath = mBsd[3];
      } else {
        continue;
      }
    }

    if (typeChar === 'l' && rawPath.includes(' -> ')) {
      rawPath = rawPath.split(' -> ')[0];
    }
    const normalized = normalizeMemberPath(rawPath);
    if (!normalized) continue;
    const isDir = typeChar === 'd' || rawPath.endsWith('/');
    const isSymlink = typeChar === 'l';
    entries.push({
      path: normalized,
      name: path.posix.basename(normalized),
      kind: isSymlink ? 'symlink' : isDir ? 'directory' : 'file',
      size: isDir ? 0 : size,
      mtime,
      compressionMethod,
    });
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
  }

  return { entries, truncated };
}

function parse7zSltListing(stdout: string): { entries: ArchiveEntry[]; truncated: boolean } {
  const blocks = stdout.split(/\r?\n\r?\n/);
  const entries: ArchiveEntry[] = [];
  let truncated = false;
  let inEntries = false;

  for (const block of blocks) {
    if (block.includes('----------')) {
      inEntries = true;
    }
    if (!inEntries) continue;
    const map: Record<string, string> = {};
    for (const line of block.split(/\r?\n/)) {
      const idx = line.indexOf(' = ');
      if (idx > 0) {
        map[line.slice(0, idx).trim()] = line.slice(idx + 3).trim();
      }
    }
    if (!map.Path) continue;
    const normalized = normalizeMemberPath(map.Path);
    if (!normalized) continue;
    const isDir = map.Folder === '+' || map.Attributes?.startsWith('D');
    const size = parseInt(map.Size || '0', 10) || 0;
    const compressedSize = map['Packed Size'] ? parseInt(map['Packed Size'], 10) || undefined : undefined;
    const mtime = map.Modified ? Date.parse(map.Modified.replace(' ', 'T') + 'Z') : undefined;
    entries.push({
      path: normalized,
      name: path.posix.basename(normalized),
      kind: isDir ? 'directory' : 'file',
      size: isDir ? 0 : size,
      compressedSize: isDir ? 0 : compressedSize,
      mtime: mtime && Number.isFinite(mtime) ? mtime : undefined,
      compressionMethod: map.Method || '7z',
      encrypted: map.Encrypted === '+',
    });
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
  }

  return { entries, truncated };
}

function runLocalExecFile(
  bin: string,
  args: string[],
  maxBytes = 4 * 1024 * 1024
): Promise<{ stdout: Buffer; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: 'buffer', maxBuffer: maxBytes, timeout: 20_000 }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return reject(new Error(`本机未安装 ${bin} 工具，无法流式预览此格式`));
        }
        return reject(new Error(stderr?.toString('utf8').trim() || err.message));
      }
      resolve({
        stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
        stderr: stderr?.toString('utf8').trim() || '',
        exitCode: 0,
      });
    });
  });
}

function tarFlagForFormat(format: ArchiveFormat): string {
  switch (format) {
    case 'tar.gz':
      return 'z';
    case 'tar.bz2':
      return 'j';
    case 'tar.xz':
      return 'J';
    default:
      return '';
  }
}

async function listViaRemoteStdout(
  sessionId: string,
  archivePath: string,
  format: ArchiveFormat
): Promise<{ entries: ArchiveEntry[]; truncated: boolean }> {
  const qPath = posixShellQuote(archivePath);
  if (format === 'tar' || format === 'tar.gz' || format === 'tar.bz2' || format === 'tar.xz') {
    const zFlag = tarFlagForFormat(format);
    const cmd = `tar -t${zFlag}vf ${qPath}`;
    const res = await execRemoteCommand(sessionId, cmd, { maxBytes: 8 * 1024 * 1024, timeoutMs: 25_000 });
    if (res.exitCode !== 0 && res.stdout.length === 0) {
      throw new Error(res.stderr || `远程 tar 列表读取失败 (exit ${res.exitCode})`);
    }
    const parsed = parseTarVerboseListing(res.stdout.toString('utf8'), format.toUpperCase());
    return { entries: parsed.entries, truncated: parsed.truncated || res.truncated };
  }

  if (format === '7z') {
    const cmd = `7z l -slt -- ${qPath}`;
    const res = await execRemoteCommand(sessionId, cmd, { maxBytes: 8 * 1024 * 1024, timeoutMs: 25_000 });
    if (res.exitCode !== 0 && res.stdout.length === 0) {
      throw new Error(res.stderr || '远程未安装 7z 工具，无法流式预览 .7z 归档');
    }
    const parsed = parse7zSltListing(res.stdout.toString('utf8'));
    return { entries: parsed.entries, truncated: parsed.truncated || res.truncated };
  }

  if (format === 'rar') {
    const cmd = `unrar lb -- ${qPath}`;
    const res = await execRemoteCommand(sessionId, cmd, { maxBytes: 4 * 1024 * 1024, timeoutMs: 25_000 });
    if (res.exitCode !== 0 && res.stdout.length === 0) {
      throw new Error(res.stderr || '远程未安装 unrar 工具，无法流式预览 .rar 归档');
    }
    const entries: ArchiveEntry[] = [];
    for (const line of res.stdout.toString('utf8').split(/\r?\n/)) {
      const normalized = normalizeMemberPath(line.trim());
      if (!normalized) continue;
      entries.push({
        path: normalized,
        name: path.posix.basename(normalized),
        kind: line.trim().endsWith('/') ? 'directory' : 'file',
        size: 0,
        compressionMethod: 'RAR',
      });
      if (entries.length >= MAX_LIST_ENTRIES) break;
    }
    return { entries, truncated: entries.length >= MAX_LIST_ENTRIES || res.truncated };
  }

  throw new Error(`暂不支持该归档格式 (${format})`);
}

async function readStreamBounded(stream: Readable, maxBytes: number): Promise<{ buffer: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve({ buffer: Buffer.concat(chunks, Math.min(total, maxBytes)), truncated });
    };

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      if (total < maxBytes) {
        const room = maxBytes - total;
        if (chunk.length <= room) {
          chunks.push(chunk);
          total += chunk.length;
        } else {
          chunks.push(chunk.subarray(0, room));
          total += room;
          truncated = true;
          stream.destroy();
          finish();
        }
      } else {
        truncated = true;
        stream.destroy();
        finish();
      }
    });
    stream.once('end', () => finish());
    stream.once('close', () => finish());
    stream.once('error', (err) => finish(err));
  });
}

export async function listArchiveEntries(
  sessionId: string,
  archivePath: string
): Promise<ArchiveListResponse> {
  const st = await statPath(sessionId, archivePath);
  if (!st || st.kind === 'directory') {
    throw new Error('压缩包文件不存在或为目录');
  }
  const format = detectArchiveFormat(st.name);
  if (!format) {
    throw new Error('暂不支持预览此压缩包格式（支持 zip / tar / tar.gz / tgz / tar.bz2 / tar.xz / 7z / rar）');
  }

  let entries: ArchiveEntry[] = [];
  let truncated = false;
  let method: ArchiveInspectMethod = 'stream-parse';

  if (format === 'zip') {
    // Always use random-access Central Directory byte-range reads (zero full download, zero extraction)
    const res = await readZipDirectory(sessionId, st.path, st.size);
    entries = res.entries.map(({ rawName: _raw, compressionCode: _cc, localHeaderOffset: _off, ...pub }) => pub);
    truncated = res.truncated;
    method = 'zip-range-index';
  } else if (format === 'tar' || format === 'tar.gz') {
    const isRemote = sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId);
    if (isRemote) {
      try {
        const res = await listViaRemoteStdout(sessionId, st.path, format);
        entries = res.entries;
        truncated = res.truncated;
        method = 'remote-stdout-stream';
      } catch {
        // Fallback to pure Node.js streaming tar/gunzip parser (e.g. SFTP-only server without SSH exec)
        const res = await scanTarStream({
          sessionId,
          archivePath: st.path,
          gzipped: format === 'tar.gz',
        });
        entries = res.entries;
        truncated = res.truncated;
        method = 'stream-parse';
      }
    } else {
      const res = await scanTarStream({
        sessionId,
        archivePath: st.path,
        gzipped: format === 'tar.gz',
      });
      entries = res.entries;
      truncated = res.truncated;
      method = 'stream-parse';
    }
  } else {
    // tar.bz2 / tar.xz / 7z / rar
    const isRemote = sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId);
    if (isRemote) {
      const res = await listViaRemoteStdout(sessionId, st.path, format);
      entries = res.entries;
      truncated = res.truncated;
      method = 'remote-stdout-stream';
    } else if (sessionId === LOCAL_SESSION_ID) {
      if (format === 'tar.bz2' || format === 'tar.xz') {
        const zFlag = tarFlagForFormat(format);
        const res = await runLocalExecFile('tar', [`-t${zFlag}vf`, st.path]);
        const parsed = parseTarVerboseListing(res.stdout.toString('utf8'), format.toUpperCase());
        entries = parsed.entries;
        truncated = parsed.truncated;
        method = 'stream-parse';
      } else if (format === '7z') {
        const res = await runLocalExecFile('7z', ['l', '-slt', '--', st.path]);
        const parsed = parse7zSltListing(res.stdout.toString('utf8'));
        entries = parsed.entries;
        truncated = parsed.truncated;
        method = 'stream-parse';
      } else if (format === 'rar') {
        const res = await runLocalExecFile('unrar', ['lb', '--', st.path]);
        for (const line of res.stdout.toString('utf8').split(/\r?\n/)) {
          const normalized = normalizeMemberPath(line.trim());
          if (!normalized) continue;
          entries.push({
            path: normalized,
            name: path.posix.basename(normalized),
            kind: line.trim().endsWith('/') ? 'directory' : 'file',
            size: 0,
            compressionMethod: 'RAR',
          });
          if (entries.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            break;
          }
        }
        method = 'stream-parse';
      }
    } else {
      throw new Error('远程会话未连接，无法预览压缩包');
    }
  }

  const totalUncompressedSize = entries.reduce((acc, e) => acc + (e.kind === 'file' ? e.size : 0), 0);

  return {
    format,
    method,
    archiveSize: st.size,
    totalEntries: entries.length,
    totalUncompressedSize,
    truncated,
    entries,
  };
}

async function readArchiveEntryBytes(
  sessionId: string,
  archivePath: string,
  archiveName: string,
  archiveSize: number,
  memberPath: string,
  maxBytes: number
): Promise<{ buffer: Buffer; truncated: boolean; entrySize: number; method: ArchiveInspectMethod }> {
  const format = detectArchiveFormat(archiveName);
  if (!format) throw new Error('不支持的压缩包格式');
  const safeMember = assertSafeMemberQuery(memberPath);

  if (format === 'zip') {
    const dir = await readZipDirectory(sessionId, archivePath, archiveSize);
    const match = dir.entries.find((e) => e.path === safeMember && e.kind === 'file');
    if (!match) throw new Error(`压缩包内未找到文件: ${safeMember}`);
    const stream = await openZipEntryStream(sessionId, archivePath, archiveSize, match);
    const read = await readStreamBounded(stream, maxBytes);
    return {
      buffer: read.buffer,
      truncated: read.truncated || match.size > maxBytes,
      entrySize: match.size,
      method: 'zip-range-index',
    };
  }

  if (format === 'tar' || format === 'tar.gz') {
    const isRemote = sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId);
    if (isRemote) {
      try {
        const zFlag = tarFlagForFormat(format);
        // Try exact path first, then ./ prefixed path
        const cmd = `tar -xO${zFlag}f ${posixShellQuote(archivePath)} -- ${posixShellQuote(safeMember)} 2>/dev/null || tar -xO${zFlag}f ${posixShellQuote(archivePath)} -- ${posixShellQuote('./' + safeMember)}`;
        const res = await execRemoteCommand(sessionId, cmd, { maxBytes, timeoutMs: 25_000 });
        if (res.exitCode === 0 || res.stdout.length > 0) {
          return {
            buffer: res.stdout,
            truncated: res.truncated,
            entrySize: res.stdout.length,
            method: 'remote-stdout-stream',
          };
        }
      } catch {
        // Fall back to pure-Node streaming tar parser
      }
    }

    const res = await scanTarStream({
      sessionId,
      archivePath,
      gzipped: format === 'tar.gz',
      targetMember: safeMember,
      maxCaptureBytes: maxBytes,
    });
    if (!res.captured) throw new Error(`压缩包内未找到文件: ${safeMember}`);
    return {
      buffer: res.captured.buffer,
      truncated: res.captured.truncated,
      entrySize: res.captured.entry.size,
      method: 'stream-parse',
    };
  }

  // tar.bz2 / tar.xz / 7z / rar
  const isRemote = sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId);
  if (isRemote) {
    let cmd: string;
    if (format === 'tar.bz2' || format === 'tar.xz') {
      const zFlag = tarFlagForFormat(format);
      cmd = `tar -xO${zFlag}f ${posixShellQuote(archivePath)} -- ${posixShellQuote(safeMember)} 2>/dev/null || tar -xO${zFlag}f ${posixShellQuote(archivePath)} -- ${posixShellQuote('./' + safeMember)}`;
    } else if (format === '7z') {
      cmd = `7z x -so -- ${posixShellQuote(archivePath)} ${posixShellQuote(safeMember)}`;
    } else {
      cmd = `unrar p -inul -- ${posixShellQuote(archivePath)} ${posixShellQuote(safeMember)}`;
    }
    const res = await execRemoteCommand(sessionId, cmd, { maxBytes, timeoutMs: 25_000 });
    if (res.exitCode !== 0 && res.stdout.length === 0) {
      throw new Error(res.stderr || `远程读取压缩包成员失败: ${safeMember}`);
    }
    return {
      buffer: res.stdout,
      truncated: res.truncated,
      entrySize: res.stdout.length,
      method: 'remote-stdout-stream',
    };
  }

  if (sessionId === LOCAL_SESSION_ID) {
    if (format === 'tar.bz2' || format === 'tar.xz') {
      const zFlag = tarFlagForFormat(format);
      try {
        const res = await runLocalExecFile('tar', [`-xO${zFlag}f`, archivePath, '--', safeMember], maxBytes + 1024);
        return {
          buffer: res.stdout.subarray(0, maxBytes),
          truncated: res.stdout.length > maxBytes,
          entrySize: res.stdout.length,
          method: 'stream-parse',
        };
      } catch {
        const res = await runLocalExecFile('tar', [`-xO${zFlag}f`, archivePath, '--', `./${safeMember}`], maxBytes + 1024);
        return {
          buffer: res.stdout.subarray(0, maxBytes),
          truncated: res.stdout.length > maxBytes,
          entrySize: res.stdout.length,
          method: 'stream-parse',
        };
      }
    }
    if (format === '7z') {
      const res = await runLocalExecFile('7z', ['x', '-so', '--', archivePath, safeMember], maxBytes + 1024);
      return {
        buffer: res.stdout.subarray(0, maxBytes),
        truncated: res.stdout.length > maxBytes,
        entrySize: res.stdout.length,
        method: 'stream-parse',
      };
    }
    if (format === 'rar') {
      const res = await runLocalExecFile('unrar', ['p', '-inul', '--', archivePath, safeMember], maxBytes + 1024);
      return {
        buffer: res.stdout.subarray(0, maxBytes),
        truncated: res.stdout.length > maxBytes,
        entrySize: res.stdout.length,
        method: 'stream-parse',
      };
    }
  }

  throw new Error('无法读取该压缩包成员');
}

export async function previewArchiveEntry(
  sessionId: string,
  archivePath: string,
  memberPath: string
): Promise<ArchiveEntryPreviewResponse> {
  const st = await statPath(sessionId, archivePath);
  if (!st || st.kind === 'directory') {
    throw new Error('压缩包文件不存在或为目录');
  }
  const safeMember = assertSafeMemberQuery(memberPath);
  const name = path.posix.basename(safeMember);
  const ext = path.posix.extname(name).replace(/^\./, '').toLowerCase();
  const { mimeType, language } = resolveFileMimeAndLang(name, ext, 'file');
  const streamUrl = `/api/fs/archive/stream?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(st.path)}&entry=${encodeURIComponent(safeMember)}`;

  // Images inside archive: serve directly via streaming endpoint without inflating twice
  if (mimeType.startsWith('image/')) {
    const format = detectArchiveFormat(st.name);
    let size = 0;
    let method: ArchiveInspectMethod = 'stream-parse';
    if (format === 'zip') {
      const dir = await readZipDirectory(sessionId, st.path, st.size);
      const match = dir.entries.find((e) => e.path === safeMember);
      if (!match) throw new Error(`压缩包内未找到文件: ${safeMember}`);
      if (match.size > MAX_PREVIEW_IMAGE_BYTES) {
        throw new Error('压缩包内图片体积过大（超过 15 MB），请直接下载单个文件查看');
      }
      size = match.size;
      method = 'zip-range-index';
    } else if (sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId)) {
      method = 'remote-stdout-stream';
    }
    return {
      entryPath: safeMember,
      name,
      kind: 'image',
      mimeType,
      size,
      truncated: false,
      streamUrl,
      method,
    };
  }

  const isMarkdown = ext === 'md' || ext === 'markdown' || ext === 'mdx';
  const isKnownText = Boolean(language || mimeType.startsWith('text/') || mimeType === 'application/json');
  const maxBytes = isKnownText || isMarkdown ? MAX_PREVIEW_TEXT_BYTES : MAX_PREVIEW_HEX_BYTES;

  const { buffer, truncated, entrySize, method } = await readArchiveEntryBytes(
    sessionId,
    st.path,
    st.name,
    st.size,
    safeMember,
    maxBytes
  );

  const probeSlice = buffer.subarray(0, Math.min(buffer.length, 4096));
  const hasNullByte = probeSlice.includes(0);

  if (isMarkdown && !hasNullByte) {
    return {
      entryPath: safeMember,
      name,
      kind: 'markdown',
      mimeType: 'text/markdown',
      size: entrySize || buffer.length,
      truncated,
      language: 'markdown',
      content: buffer.toString('utf8'),
      streamUrl,
      method,
    };
  }

  if ((isKnownText || !hasNullByte) && !hasNullByte) {
    return {
      entryPath: safeMember,
      name,
      kind: 'text',
      mimeType: mimeType === 'application/octet-stream' ? 'text/plain' : mimeType,
      size: entrySize || buffer.length,
      truncated,
      language,
      content: buffer.toString('utf8'),
      streamUrl,
      method,
    };
  }

  return {
    entryPath: safeMember,
    name,
    kind: 'binary',
    mimeType,
    size: entrySize || buffer.length,
    truncated: truncated || entrySize > buffer.length,
    hexPreview: formatHexPreview(buffer.subarray(0, MAX_PREVIEW_HEX_BYTES), 0),
    streamUrl,
    method,
  };
}

/**
 * Streams a single archive member directly to HTTP response without extracting to any temp directory.
 */
export async function createArchiveEntryStream(
  sessionId: string,
  archivePath: string,
  memberPath: string
): Promise<{ stream: Readable; name: string; mimeType: string; size?: number }> {
  const st = await statPath(sessionId, archivePath);
  if (!st || st.kind === 'directory') {
    throw new Error('压缩包文件不存在或为目录');
  }
  const format = detectArchiveFormat(st.name);
  if (!format) throw new Error('不支持的压缩包格式');
  const safeMember = assertSafeMemberQuery(memberPath);
  const name = path.posix.basename(safeMember);
  const ext = path.posix.extname(name).replace(/^\./, '').toLowerCase();
  const { mimeType } = resolveFileMimeAndLang(name, ext, 'file');

  // Guard zip-bomb amplification on streamed output
  const guardStream = (src: Readable, maxBytes: number): Readable => {
    const out = new PassThrough();
    let sent = 0;
    src.on('data', (chunk: Buffer) => {
      sent += chunk.length;
      if (sent > maxBytes) {
        src.destroy();
        out.destroy(new Error('解压流超过安全大小上限，已中止'));
        return;
      }
      out.write(chunk);
    });
    src.once('end', () => out.end());
    src.once('error', (err) => out.destroy(err));
    out.once('close', () => {
      if (!src.destroyed) src.destroy();
    });
    return out;
  };

  if (format === 'zip') {
    const dir = await readZipDirectory(sessionId, st.path, st.size);
    const match = dir.entries.find((e) => e.path === safeMember && e.kind === 'file');
    if (!match) throw new Error(`压缩包内未找到文件: ${safeMember}`);
    const stream = await openZipEntryStream(sessionId, st.path, st.size, match);
    return {
      stream: guardStream(stream, MAX_STREAM_DOWNLOAD_BYTES),
      name,
      mimeType,
      size: match.size,
    };
  }

  const isRemote = sessionId !== LOCAL_SESSION_ID && isRemoteSessionConnected(sessionId);
  if (isRemote) {
    if (format === 'tar' || format === 'tar.gz' || format === 'tar.bz2' || format === 'tar.xz') {
      const zFlag = tarFlagForFormat(format);
      const cmd = `tar -xO${zFlag}f ${posixShellQuote(st.path)} -- ${posixShellQuote(safeMember)}`;
      try {
        const ch = await execRemoteCommandStream(sessionId, cmd);
        return { stream: guardStream(ch, MAX_STREAM_DOWNLOAD_BYTES), name, mimeType };
      } catch {
        // Fallback below for tar / tar.gz
      }
    } else if (format === '7z') {
      const ch = await execRemoteCommandStream(
        sessionId,
        `7z x -so -- ${posixShellQuote(st.path)} ${posixShellQuote(safeMember)}`
      );
      return { stream: guardStream(ch, MAX_STREAM_DOWNLOAD_BYTES), name, mimeType };
    } else if (format === 'rar') {
      const ch = await execRemoteCommandStream(
        sessionId,
        `unrar p -inul -- ${posixShellQuote(st.path)} ${posixShellQuote(safeMember)}`
      );
      return { stream: guardStream(ch, MAX_STREAM_DOWNLOAD_BYTES), name, mimeType };
    }
  }

  if (format === 'tar' || format === 'tar.gz') {
    const res = await scanTarStream({
      sessionId,
      archivePath: st.path,
      gzipped: format === 'tar.gz',
      targetMember: safeMember,
      maxCaptureBytes: 64 * 1024 * 1024,
    });
    if (!res.captured) throw new Error(`压缩包内未找到文件: ${safeMember}`);
    const pt = new PassThrough();
    pt.end(res.captured.buffer);
    return { stream: pt, name, mimeType, size: res.captured.buffer.length };
  }

  if (sessionId === LOCAL_SESSION_ID) {
    let bin = 'tar';
    let args: string[] = [];
    if (format === 'tar.bz2' || format === 'tar.xz') {
      bin = 'tar';
      args = [`-xO${tarFlagForFormat(format)}f`, st.path, '--', safeMember];
    } else if (format === '7z') {
      bin = '7z';
      args = ['x', '-so', '--', st.path, safeMember];
    } else if (format === 'rar') {
      bin = 'unrar';
      args = ['p', '-inul', '--', st.path, safeMember];
    }
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const stream = guardStream(child.stdout, MAX_STREAM_DOWNLOAD_BYTES);
    stream.once('close', () => {
      if (!child.killed) child.kill();
    });
    return { stream, name, mimeType };
  }

  throw new Error('无法流式读取该压缩包成员');
}
