import { readByteRange, statPath } from './sessionManager.ts';
import type { MediaMetadata } from '../src/shared/types.ts';

const MAX_HEADER_BYTES = 512 * 1024; // 512 KB header budget (covers EXIF, ID3v2 with cover art, FLAC metadata, MP4 moov)
const MAX_COVER_BYTES = 450 * 1024; // Cap embedded cover art data URL payload

function cleanText(raw: string): string {
  return raw.replace(/\0+$/g, '').trim();
}

function decodeId3Text(buf: Buffer, encoding: number): string {
  if (buf.length === 0) return '';
  if (encoding === 0) {
    // ISO-8859-1 / Latin-1
    return cleanText(buf.toString('latin1'));
  }
  if (encoding === 1) {
    // UTF-16 with BOM
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      // UTF-16BE -> swap pairs for Node utf16le
      const body = buf.subarray(2);
      const swapped = Buffer.allocUnsafe(body.length - (body.length % 2));
      for (let i = 0; i + 1 < body.length; i += 2) {
        swapped[i] = body[i + 1];
        swapped[i + 1] = body[i];
      }
      return cleanText(swapped.toString('utf16le'));
    }
    const start = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe ? 2 : 0;
    return cleanText(buf.subarray(start).toString('utf16le'));
  }
  if (encoding === 2) {
    // UTF-16BE without BOM
    const swapped = Buffer.allocUnsafe(buf.length - (buf.length % 2));
    for (let i = 0; i + 1 < buf.length; i += 2) {
      swapped[i] = buf[i + 1];
      swapped[i + 1] = buf[i];
    }
    return cleanText(swapped.toString('utf16le'));
  }
  return cleanText(buf.toString('utf8'));
}

function readSynchsafeInt(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

function parsePngMetadata(buf: Buffer, meta: MediaMetadata): void {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, followed by IHDR chunk at offset 8
  if (buf.length < 29) return;
  if (buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return;
  meta.format = 'PNG';
  meta.width = buf.readUInt32BE(16);
  meta.height = buf.readUInt32BE(20);
  meta.bitDepth = buf[24];
}

function parseGifMetadata(buf: Buffer, meta: MediaMetadata): void {
  if (buf.length < 10) return;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return;
  meta.format = 'GIF';
  meta.width = buf.readUInt16LE(6);
  meta.height = buf.readUInt16LE(8);
}

function parseWebpMetadata(buf: Buffer, meta: MediaMetadata): void {
  if (buf.length < 30) return;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return;
  meta.format = 'WebP';
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    meta.width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    meta.height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
  } else if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    meta.width = (bits & 0x3fff) + 1;
    meta.height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    meta.width = buf.readUInt16LE(26) & 0x3fff;
    meta.height = buf.readUInt16LE(28) & 0x3fff;
  }
}

function parseSvgMetadata(buf: Buffer, meta: MediaMetadata): void {
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf8');
  if (!head.includes('<svg')) return;
  meta.format = 'SVG';
  const widthMatch = head.match(/\bwidth\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
  const heightMatch = head.match(/\bheight\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
  if (widthMatch && heightMatch) {
    meta.width = Math.round(Number(widthMatch[1]));
    meta.height = Math.round(Number(heightMatch[1]));
    return;
  }
  const viewBox = head.match(/\bviewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i);
  if (viewBox) {
    meta.width = Math.round(Number(viewBox[1]));
    meta.height = Math.round(Number(viewBox[2]));
  }
}

function parseExifApp1(buf: Buffer, start: number, len: number, meta: MediaMetadata): void {
  if (len < 14 || start + len > buf.length) return;
  if (buf.toString('ascii', start, start + 6) !== 'Exif\0\0') return;
  const tiffStart = start + 6;
  const endianTag = buf.toString('ascii', tiffStart, tiffStart + 2);
  const le = endianTag === 'II';
  if (!le && endianTag !== 'MM') return;

  const u16 = (off: number) => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const u32 = (off: number) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const maxEnd = start + len;

  const readAscii = (valOffset: number, count: number): string => {
    if (count <= 0 || count > 256) return '';
    const abs = count <= 4 ? valOffset : tiffStart + u32(valOffset);
    if (abs < tiffStart || abs + count > maxEnd) return '';
    return cleanText(buf.subarray(abs, abs + count).toString('utf8'));
  };

  const readRational = (valOffset: number): [number, number] | null => {
    const abs = tiffStart + u32(valOffset);
    if (abs < tiffStart || abs + 8 > maxEnd) return null;
    const num = u32(abs);
    const den = u32(abs + 4);
    if (!den) return null;
    return [num, den];
  };

  const parseIfd = (ifdRelOffset: number, isExifSub: boolean) => {
    const ifdAbs = tiffStart + ifdRelOffset;
    if (ifdAbs < tiffStart || ifdAbs + 2 > maxEnd) return;
    const count = Math.min(u16(ifdAbs), 128);
    let exifSubPtr = 0;

    for (let i = 0; i < count; i++) {
      const entry = ifdAbs + 2 + i * 12;
      if (entry + 12 > maxEnd) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const numValues = u32(entry + 4);
      const valOff = entry + 8;

      if (!isExifSub) {
        if (tag === 0x010f && type === 2) meta.cameraMake = readAscii(valOff, numValues);
        else if (tag === 0x0110 && type === 2) meta.cameraModel = readAscii(valOff, numValues);
        else if (tag === 0x8769) exifSubPtr = u32(valOff);
      } else {
        if (tag === 0x9003 && type === 2) meta.dateTaken = readAscii(valOff, numValues);
        else if (tag === 0xa434 && type === 2) meta.lens = readAscii(valOff, numValues);
        else if (tag === 0x8827 && (type === 3 || type === 4)) {
          meta.iso = type === 3 ? u16(valOff) : u32(valOff);
        } else if (tag === 0x829a && type === 5) {
          const rat = readRational(valOff);
          if (rat) {
            const [num, den] = rat;
            if (num > 0 && num < den) {
              meta.shutterSpeed = `1/${Math.round(den / num)}s`;
            } else {
              meta.shutterSpeed = `${+(num / den).toFixed(2)}s`;
            }
          }
        } else if (tag === 0x829d && type === 5) {
          const rat = readRational(valOff);
          if (rat) {
            const val = rat[0] / rat[1];
            if (val > 0) meta.aperture = `f/${+val.toFixed(1)}`;
          }
        } else if (tag === 0x920a && type === 5) {
          const rat = readRational(valOff);
          if (rat) {
            const val = rat[0] / rat[1];
            if (val > 0) meta.focalLength = `${Math.round(val)}mm`;
          }
        }
      }
    }

    if (!isExifSub && exifSubPtr > 0) {
      parseIfd(exifSubPtr, true);
    }
  };

  if (tiffStart + 8 <= maxEnd) {
    const firstIfd = u32(tiffStart + 4);
    parseIfd(firstIfd, false);
  }
}

function parseJpegMetadata(buf: Buffer, meta: MediaMetadata): void {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return;
  meta.format = 'JPEG';
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2) break;
    const dataStart = offset + 4;
    const dataLen = segLen - 2;

    if (marker === 0xe1) {
      parseExifApp1(buf, dataStart, Math.min(dataLen, buf.length - dataStart), meta);
    } else if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (dataStart + 5 < buf.length) {
        meta.bitDepth = buf[dataStart];
        meta.height = buf.readUInt16BE(dataStart + 1);
        meta.width = buf.readUInt16BE(dataStart + 3);
      }
    }
    offset += 2 + segLen;
  }
}

const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000, 0];
const MPEG2_SAMPLE_RATES = [22050, 24000, 16000, 0];

function parseMp3Metadata(buf: Buffer, totalSize: number, meta: MediaMetadata): void {
  meta.format = 'MP3';
  let audioStart = 0;

  // ID3v2 header
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const major = buf[3];
    const flags = buf[5];
    const tagSize = readSynchsafeInt(buf, 6);
    audioStart = 10 + tagSize;
    let pos = 10;
    if (flags & 0x40 && pos + 4 <= buf.length) {
      const extSize = major === 4 ? readSynchsafeInt(buf, pos) : buf.readUInt32BE(pos);
      pos += Math.max(4, extSize);
    }
    const end = Math.min(buf.length, 10 + tagSize);

    while (pos < end) {
      if (major === 2) {
        if (pos + 6 > end) break;
        const id = buf.toString('ascii', pos, pos + 3);
        const frameSize = (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5];
        pos += 6;
        if (!/^[A-Z0-9]{3}$/.test(id) || frameSize <= 0 || pos + frameSize > end) break;
        const body = buf.subarray(pos, pos + frameSize);
        if (id === 'TT2') meta.title = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TP1') meta.artist = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TAL') meta.album = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TYE') meta.year = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TCO') meta.genre = decodeId3Text(body.subarray(1), body[0]);
        pos += frameSize;
      } else {
        if (pos + 10 > end) break;
        const id = buf.toString('ascii', pos, pos + 4);
        const frameSize =
          major === 4 ? readSynchsafeInt(buf, pos + 4) : buf.readUInt32BE(pos + 4);
        pos += 10;
        if (!/^[A-Z0-9]{4}$/.test(id) || frameSize <= 0 || pos + frameSize > end) break;
        const body = buf.subarray(pos, pos + frameSize);

        if (id === 'TIT2') meta.title = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TPE1') meta.artist = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TALB') meta.album = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'TDRC' || id === 'TYER') {
          const yr = decodeId3Text(body.subarray(1), body[0]);
          if (yr) meta.year = yr.slice(0, 4);
        } else if (id === 'TCON') meta.genre = decodeId3Text(body.subarray(1), body[0]);
        else if (id === 'APIC' && !meta.coverDataUrl && body.length > 16) {
          const enc = body[0];
          const mimeEnd = body.indexOf(0, 1);
          if (mimeEnd > 1 && mimeEnd + 2 < body.length) {
            let mime = body.subarray(1, mimeEnd).toString('latin1').trim() || 'image/jpeg';
            if (mime === 'jpg' || mime === 'image/jpg') mime = 'image/jpeg';
            // Picture type is 1 byte at mimeEnd + 1, followed by null-terminated description
            let descIdx = mimeEnd + 2;
            if (enc === 1 || enc === 2) {
              while (descIdx + 1 < body.length && !(body[descIdx] === 0 && body[descIdx + 1] === 0)) {
                descIdx += 2;
              }
              descIdx += 2;
            } else {
              const zeroPos = body.indexOf(0, descIdx);
              descIdx = zeroPos >= 0 ? zeroPos + 1 : body.length;
            }
            const imgBuf = body.subarray(descIdx);
            if (imgBuf.length > 32 && imgBuf.length <= MAX_COVER_BYTES && /^image\/[a-z0-9.+-]+$/i.test(mime)) {
              meta.coverDataUrl = `data:${mime};base64,${imgBuf.toString('base64')}`;
            }
          }
        }
        pos += frameSize;
      }
    }
  }

  // Scan first MPEG audio frame header for bitrate, sampleRate, channels, estimated duration
  const scanStart = Math.min(audioStart, buf.length);
  for (let i = scanStart; i + 4 < Math.min(buf.length, scanStart + 32768); i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const versionBits = (buf[i + 1] >> 3) & 0x03;
      const layerBits = (buf[i + 1] >> 1) & 0x03;
      const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
      const sampleRateIdx = (buf[i + 2] >> 2) & 0x03;
      const channelMode = (buf[i + 3] >> 6) & 0x03;
      if (versionBits === 1 || layerBits === 0 || bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
        continue;
      }
      const isMpeg1 = versionBits === 3;
      const bitrate = isMpeg1 ? MPEG1_L3_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx];
      const sampleRate = isMpeg1 ? MPEG1_SAMPLE_RATES[sampleRateIdx] : MPEG2_SAMPLE_RATES[sampleRateIdx];
      if (bitrate > 0 && sampleRate > 0) {
        meta.bitrate = bitrate;
        meta.sampleRate = sampleRate;
        meta.channels = channelMode === 3 ? 1 : 2;
        meta.codec = 'MPEG Audio';
        const audioBytes = Math.max(0, totalSize - audioStart);
        if (audioBytes > 0) {
          meta.duration = Math.round((audioBytes * 8) / (bitrate * 1000));
        }
        break;
      }
    }
  }
}

function parseFlacMetadata(buf: Buffer, meta: MediaMetadata): void {
  if (buf.length < 42 || buf.toString('ascii', 0, 4) !== 'fLaC') return;
  meta.format = 'FLAC';
  meta.codec = 'FLAC';
  let pos = 4;
  while (pos + 4 <= buf.length) {
    const header = buf[pos];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    pos += 4;
    if (pos + blockLen > buf.length) break;
    const block = buf.subarray(pos, pos + blockLen);

    if (blockType === 0 && block.length >= 18) {
      // STREAMINFO
      const sampleRate = (block[10] << 12) | (block[11] << 4) | (block[12] >> 4);
      const channels = ((block[12] >> 1) & 0x07) + 1;
      const bitDepth = (((block[12] & 0x01) << 4) | (block[13] >> 4)) + 1;
      const totalSamplesHi = block[13] & 0x0f;
      const totalSamplesLo = block.readUInt32BE(14);
      const totalSamples = totalSamplesHi * 0x100000000 + totalSamplesLo;
      meta.sampleRate = sampleRate;
      meta.channels = channels;
      meta.bitDepth = bitDepth;
      if (sampleRate > 0 && totalSamples > 0) {
        meta.duration = Math.round(totalSamples / sampleRate);
      }
    } else if (blockType === 4 && block.length >= 8) {
      // VORBIS_COMMENT
      let cPos = 0;
      const vendorLen = block.readUInt32LE(cPos);
      cPos += 4 + vendorLen;
      if (cPos + 4 <= block.length) {
        const count = Math.min(block.readUInt32LE(cPos), 128);
        cPos += 4;
        for (let i = 0; i < count && cPos + 4 <= block.length; i++) {
          const itemLen = block.readUInt32LE(cPos);
          cPos += 4;
          if (cPos + itemLen > block.length) break;
          const str = block.subarray(cPos, cPos + itemLen).toString('utf8');
          cPos += itemLen;
          const eq = str.indexOf('=');
          if (eq <= 0) continue;
          const key = str.slice(0, eq).toUpperCase();
          const val = str.slice(eq + 1).trim();
          if (key === 'TITLE') meta.title = val;
          else if (key === 'ARTIST') meta.artist = val;
          else if (key === 'ALBUM') meta.album = val;
          else if (key === 'DATE' || key === 'YEAR') meta.year = val.slice(0, 4);
          else if (key === 'GENRE') meta.genre = val;
        }
      }
    } else if (blockType === 6 && !meta.coverDataUrl && block.length >= 32) {
      // PICTURE
      let pPos = 4; // skip picture type
      const mimeLen = block.readUInt32BE(pPos);
      pPos += 4;
      if (pPos + mimeLen + 4 <= block.length) {
        const mime = block.subarray(pPos, pPos + mimeLen).toString('latin1').trim() || 'image/jpeg';
        pPos += mimeLen;
        const descLen = block.readUInt32BE(pPos);
        pPos += 4 + descLen + 16; // skip desc + width/height/depth/colors
        if (pPos + 4 <= block.length) {
          const dataLen = block.readUInt32BE(pPos);
          pPos += 4;
          if (dataLen > 32 && dataLen <= MAX_COVER_BYTES && pPos + dataLen <= block.length && /^image\/[a-z0-9.+-]+$/i.test(mime)) {
            meta.coverDataUrl = `data:${mime};base64,${block.subarray(pPos, pPos + dataLen).toString('base64')}`;
          }
        }
      }
    }

    pos += blockLen;
    if (isLast) break;
  }
}

function parseWavMetadata(buf: Buffer, meta: MediaMetadata): void {
  if (buf.length < 44) return;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return;
  meta.format = 'WAV';
  meta.codec = 'PCM';
  let pos = 12;
  let byteRate = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ' && pos + 24 <= buf.length) {
      meta.channels = buf.readUInt16LE(pos + 10);
      meta.sampleRate = buf.readUInt32LE(pos + 12);
      byteRate = buf.readUInt32LE(pos + 16);
      meta.bitDepth = buf.readUInt16LE(pos + 22);
      if (byteRate > 0) meta.bitrate = Math.round((byteRate * 8) / 1000);
    } else if (id === 'data' && byteRate > 0 && size > 0) {
      meta.duration = Math.round(size / byteRate);
    }
    pos += 8 + size + (size % 2);
  }
}

function parseMp4Boxes(buf: Buffer, start: number, end: number, meta: MediaMetadata, depth = 0): void {
  if (depth > 8) return;
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    let headerSize = 8;
    if (size === 1 && pos + 16 <= end) {
      const hi = buf.readUInt32BE(pos + 8);
      const lo = buf.readUInt32BE(pos + 12);
      size = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) {
      // Allow partial parse if moov extends slightly beyond header slice
      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'udta' || type === 'meta' || type === 'ilst') {
        size = end - pos;
      } else {
        break;
      }
    }

    const bodyStart = pos + headerSize;
    const boxEnd = Math.min(end, pos + size);

    if (type === 'ftyp' && bodyStart + 4 <= boxEnd) {
      const brand = buf.toString('ascii', bodyStart, bodyStart + 4).trim();
      if (!meta.format) meta.format = brand.startsWith('M4A') ? 'M4A' : brand.startsWith('qt') ? 'MOV' : 'MP4';
    } else if (type === 'mvhd' && bodyStart + 20 <= boxEnd) {
      const version = buf[bodyStart];
      if (version === 0 && bodyStart + 20 <= boxEnd) {
        const timescale = buf.readUInt32BE(bodyStart + 12);
        const duration = buf.readUInt32BE(bodyStart + 16);
        if (timescale > 0 && duration > 0) meta.duration = Math.round(duration / timescale);
      } else if (version === 1 && bodyStart + 32 <= boxEnd) {
        const timescale = buf.readUInt32BE(bodyStart + 20);
        const hi = buf.readUInt32BE(bodyStart + 24);
        const lo = buf.readUInt32BE(bodyStart + 28);
        const duration = hi * 0x100000000 + lo;
        if (timescale > 0 && duration > 0) meta.duration = Math.round(duration / timescale);
      }
    } else if (type === 'tkhd' && bodyStart + 84 <= boxEnd) {
      const version = buf[bodyStart];
      const dimOffset = version === 1 ? bodyStart + 88 : bodyStart + 76;
      if (dimOffset + 8 <= boxEnd) {
        const w = buf.readUInt32BE(dimOffset) >> 16;
        const h = buf.readUInt32BE(dimOffset + 4) >> 16;
        if (w > 0 && h > 0 && (!meta.width || w > meta.width)) {
          meta.width = w;
          meta.height = h;
        }
      }
    } else if (type === 'stsd' && bodyStart + 16 <= boxEnd) {
      const codecTag = buf.toString('ascii', bodyStart + 12, bodyStart + 16);
      const codecMap: Record<string, string> = {
        avc1: 'H.264 / AVC',
        hvc1: 'H.265 / HEVC',
        hev1: 'H.265 / HEVC',
        av01: 'AV1',
        vp09: 'VP9',
        mp4a: 'AAC',
        alac: 'ALAC',
        Opus: 'Opus',
      };
      if (codecMap[codecTag]) {
        if (!meta.codec || meta.kind === 'video') {
          if (meta.kind === 'video' && (codecTag === 'avc1' || codecTag === 'hvc1' || codecTag === 'hev1' || codecTag === 'av01' || codecTag === 'vp09')) {
            meta.codec = codecMap[codecTag];
          } else if (!meta.codec) {
            meta.codec = codecMap[codecTag];
          }
        }
      }
    } else if (type === 'meta' && bodyStart + 4 < boxEnd) {
      parseMp4Boxes(buf, bodyStart + 4, boxEnd, meta, depth + 1);
    } else if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl' || type === 'udta' || type === 'ilst') {
      parseMp4Boxes(buf, bodyStart, boxEnd, meta, depth + 1);
    } else if (
      type === '\xa9nam' ||
      type === '\xa9ART' ||
      type === '\xa9alb' ||
      type === '\xa9day' ||
      type === '\xa9gen' ||
      type === 'covr'
    ) {
      // iTunes metadata atom contains a 'data' sub-box
      let dPos = bodyStart;
      while (dPos + 16 <= boxEnd) {
        const dSize = buf.readUInt32BE(dPos);
        const dType = buf.toString('ascii', dPos + 4, dPos + 8);
        if (dSize < 16 || dPos + dSize > boxEnd) break;
        if (dType === 'data') {
          const dataType = buf.readUInt32BE(dPos + 8);
          const payload = buf.subarray(dPos + 16, dPos + dSize);
          if (type === 'covr' && !meta.coverDataUrl && payload.length > 32 && payload.length <= MAX_COVER_BYTES) {
            const mime = dataType === 14 ? 'image/png' : 'image/jpeg';
            meta.coverDataUrl = `data:${mime};base64,${payload.toString('base64')}`;
          } else if (type !== 'covr') {
            const val = cleanText(payload.toString('utf8'));
            if (type === '\xa9nam') meta.title = val;
            else if (type === '\xa9ART') meta.artist = val;
            else if (type === '\xa9alb') meta.album = val;
            else if (type === '\xa9day') meta.year = val.slice(0, 4);
            else if (type === '\xa9gen') meta.genre = val;
          }
          break;
        }
        dPos += dSize;
      }
    }

    pos += size;
  }
}

export async function extractMediaMetadata(sessionId: string, filePath: string): Promise<MediaMetadata> {
  const entry = await statPath(sessionId, filePath);
  if (!entry) throw new Error('文件不存在');
  if (entry.kind === 'directory') throw new Error('目标路径是目录');

  const ext = entry.extension.toLowerCase();
  const mime = entry.mimeType || 'application/octet-stream';
  const kind: MediaMetadata['kind'] = mime.startsWith('image/')
    ? 'image'
    : mime.startsWith('audio/')
      ? 'audio'
      : 'video';

  const meta: MediaMetadata = {
    kind,
    mimeType: mime,
    size: entry.size,
    format: ext ? ext.toUpperCase() : undefined,
  };

  if (entry.size <= 0) return meta;

  const readLen = Math.min(entry.size, MAX_HEADER_BYTES);
  const head = await readByteRange(sessionId, entry.path, 0, readLen, entry.size);

  if (kind === 'image') {
    if (ext === 'png' || mime === 'image/png') parsePngMetadata(head, meta);
    else if (ext === 'jpg' || ext === 'jpeg' || mime === 'image/jpeg') parseJpegMetadata(head, meta);
    else if (ext === 'webp' || mime === 'image/webp') parseWebpMetadata(head, meta);
    else if (ext === 'gif' || mime === 'image/gif') parseGifMetadata(head, meta);
    else if (ext === 'svg' || mime === 'image/svg+xml') parseSvgMetadata(head, meta);
    else {
      // Fallback signature sniffing
      parsePngMetadata(head, meta);
      parseJpegMetadata(head, meta);
      parseWebpMetadata(head, meta);
      parseGifMetadata(head, meta);
    }
    return meta;
  }

  if (kind === 'audio') {
    if (ext === 'mp3' || mime === 'audio/mpeg') {
      parseMp3Metadata(head, entry.size, meta);
      // ID3v1 tail fallback if title/artist missing
      if ((!meta.title || !meta.artist) && entry.size >= 128) {
        const tail = await readByteRange(sessionId, entry.path, entry.size - 128, 128, entry.size);
        if (tail.length === 128 && tail.toString('ascii', 0, 3) === 'TAG') {
          if (!meta.title) meta.title = cleanText(tail.subarray(3, 33).toString('latin1')) || undefined;
          if (!meta.artist) meta.artist = cleanText(tail.subarray(33, 63).toString('latin1')) || undefined;
          if (!meta.album) meta.album = cleanText(tail.subarray(63, 93).toString('latin1')) || undefined;
          if (!meta.year) meta.year = cleanText(tail.subarray(93, 97).toString('latin1')) || undefined;
        }
      }
    } else if (ext === 'flac' || mime === 'audio/flac') {
      parseFlacMetadata(head, meta);
    } else if (ext === 'wav' || mime === 'audio/wav') {
      parseWavMetadata(head, meta);
    } else if (ext === 'm4a' || ext === 'aac' || ext === 'mp4') {
      parseMp4Boxes(head, 0, head.length, meta);
    }
    if (!meta.bitrate && meta.duration && meta.duration > 0 && entry.size > 0) {
      meta.bitrate = Math.round((entry.size * 8) / (meta.duration * 1000));
    }
    return meta;
  }

  // Video
  if (ext === 'mp4' || ext === 'mov' || ext === 'm4v' || mime === 'video/mp4' || mime === 'video/quicktime') {
    parseMp4Boxes(head, 0, head.length, meta);
    // If moov atom is at the tail of an unoptimized MP4, try reading the last 256 KB
    if (!meta.duration && !meta.width && entry.size > MAX_HEADER_BYTES) {
      const tailLen = Math.min(256 * 1024, entry.size - readLen);
      if (tailLen > 16) {
        const tail = await readByteRange(sessionId, entry.path, entry.size - tailLen, tailLen, entry.size);
        const moovIdx = tail.indexOf('moov');
        if (moovIdx >= 4) {
          parseMp4Boxes(tail, moovIdx - 4, tail.length, meta);
        }
      }
    }
  } else if (ext === 'webm' || ext === 'mkv') {
    meta.format = ext.toUpperCase();
  }

  if (!meta.bitrate && meta.duration && meta.duration > 0 && entry.size > 0) {
    meta.bitrate = Math.round((entry.size * 8) / (meta.duration * 1000));
  }

  return meta;
}
