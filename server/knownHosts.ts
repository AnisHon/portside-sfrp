import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface HostKeyCheckResult {
  status: 'trusted' | 'unknown' | 'mismatch';
  algorithm: string;
  fingerprint: string;
  previousFingerprint?: string;
}

export function getKnownHostsPath(): string {
  return path.join(os.homedir(), '.ssh', 'known_hosts');
}

export function computeSha256Fingerprint(keyBuffer: Buffer): string {
  const hash = crypto.createHash('sha256').update(keyBuffer).digest('base64').replace(/=+$/, '');
  return `SHA256:${hash}`;
}

export function parseSshKeyAlgorithm(keyBuffer: Buffer): string {
  try {
    if (keyBuffer.length < 4) return 'unknown';
    const len = keyBuffer.readUInt32BE(0);
    if (len > 0 && len <= 64 && keyBuffer.length >= 4 + len) {
      return keyBuffer.subarray(4, 4 + len).toString('ascii');
    }
  } catch {
    // Fallback
  }
  return 'ssh-key';
}

function formatHostPattern(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

function hostMatchesEntry(hostField: string, host: string, port: number): boolean {
  const target = formatHostPattern(host, port).toLowerCase();
  const bareHost = host.toLowerCase();

  // OpenSSH hashed hostname format: |1|base64salt|base64hash
  if (hostField.startsWith('|1|')) {
    const parts = hostField.split('|');
    if (parts.length === 4) {
      try {
        const salt = Buffer.from(parts[2], 'base64');
        const expected = parts[3];
        const hmacTarget = crypto.createHmac('sha1', salt).update(target).digest('base64');
        if (hmacTarget === expected) return true;
        if (port === 22) {
          const hmacBare = crypto.createHmac('sha1', salt).update(bareHost).digest('base64');
          if (hmacBare === expected) return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  const candidates = hostField.split(',');
  for (const item of candidates) {
    const clean = item.trim().toLowerCase();
    if (!clean || clean.startsWith('!')) continue;
    if (clean === target) return true;
    if (port === 22 && clean === bareHost) return true;
  }
  return false;
}

export function verifyKnownHostKey(host: string, port: number, keyBuffer: Buffer): HostKeyCheckResult {
  const algorithm = parseSshKeyAlgorithm(keyBuffer);
  const fingerprint = computeSha256Fingerprint(keyBuffer);
  const incomingB64 = keyBuffer.toString('base64');
  const khPath = getKnownHostsPath();

  if (!fs.existsSync(khPath)) {
    return { status: 'unknown', algorithm, fingerprint };
  }

  let content: string;
  try {
    content = fs.readFileSync(khPath, 'utf8');
  } catch {
    return { status: 'unknown', algorithm, fingerprint };
  }

  let matchedDifferentKey: string | undefined;
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('@revoked')) continue;

    const parts = line.split(/\s+/);
    let idx = 0;
    if (parts[0]?.startsWith('@')) idx = 1;
    const hostField = parts[idx];
    const keyType = parts[idx + 1];
    const keyB64 = parts[idx + 2];
    if (!hostField || !keyType || !keyB64) continue;

    if (hostMatchesEntry(hostField, host, port)) {
      if (keyB64 === incomingB64) {
        return { status: 'trusted', algorithm, fingerprint };
      }
      if (keyType === algorithm) {
        try {
          matchedDifferentKey = computeSha256Fingerprint(Buffer.from(keyB64, 'base64'));
        } catch {
          matchedDifferentKey = 'unknown';
        }
      }
    }
  }

  if (matchedDifferentKey) {
    return {
      status: 'mismatch',
      algorithm,
      fingerprint,
      previousFingerprint: matchedDifferentKey,
    };
  }

  return { status: 'unknown', algorithm, fingerprint };
}

export function trustAndSaveHostKey(
  host: string,
  port: number,
  keyBuffer: Buffer,
  replaceExisting = false
): void {
  const sshDir = path.join(os.homedir(), '.ssh');
  if (!fs.existsSync(sshDir)) {
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  }
  const khPath = getKnownHostsPath();
  const algorithm = parseSshKeyAlgorithm(keyBuffer);
  const hostEntry = formatHostPattern(host, port);
  const newLine = `${hostEntry} ${algorithm} ${keyBuffer.toString('base64')}`;

  let lines: string[] = [];
  if (fs.existsSync(khPath)) {
    lines = fs.readFileSync(khPath, 'utf8').split(/\r?\n/);
  }

  if (replaceExisting) {
    lines = lines.filter((rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) return true;
      const parts = trimmed.split(/\s+/);
      const idx = parts[0]?.startsWith('@') ? 1 : 0;
      const hostField = parts[idx];
      const keyType = parts[idx + 1];
      if (hostField && keyType === algorithm && hostMatchesEntry(hostField, host, port)) {
        return false;
      }
      return true;
    });
  }

  const cleaned = lines.filter((l, i) => !(i === lines.length - 1 && l === ''));
  cleaned.push(newLine);
  fs.writeFileSync(khPath, cleaned.join('\n') + '\n', { mode: 0o600 });
}
