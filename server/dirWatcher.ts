import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { getSessionInfo, listDirectory, LOCAL_SESSION_ID } from './sessionManager.ts';

function resolveLocalWatchPath(inputPath: string): string {
  const home = process.env.PORTSIDE_LOCAL_HOME?.trim() || os.homedir();
  if (!inputPath || inputPath === '~') return path.resolve(home);
  if (inputPath.startsWith('~/')) return path.resolve(home, inputPath.slice(2));
  return path.resolve(inputPath);
}

async function computeDirSignature(sessionId: string, dirPath: string): Promise<string | null> {
  try {
    const { entries } = await listDirectory(sessionId, dirPath);
    const hash = crypto.createHash('sha1');
    // Sort deterministically so readdir order differences do not cause false positives
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const e of sorted) {
      hash.update(`${e.name}|${e.kind}|${e.size}|${e.mtime}|${e.mode}\n`);
    }
    return hash.digest('hex');
  } catch {
    return null;
  }
}

export function watchDirectorySse(sessionId: string, dirPath: string, res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let fsWatcher: fs.FSWatcher | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let polling = false;
  let lastSig: string | null = null;

  const safeWrite = (chunk: string) => {
    if (closed) return;
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };

  const emitChange = () => {
    safeWrite(`event: change\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  };

  const scheduleDebouncedChange = () => {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      emitChange();
    }, 180);
  };

  const startPollingFallback = (intervalMs: number) => {
    if (pollTimer || closed) return;
    // Capture initial baseline signature without firing a spurious initial refresh
    void computeDirSignature(sessionId, dirPath).then((sig) => {
      lastSig = sig;
    });
    pollTimer = setInterval(async () => {
      if (closed || polling) return;
      if (sessionId !== LOCAL_SESSION_ID && !getSessionInfo(sessionId)) {
        cleanup();
        try {
          res.end();
        } catch {
          // Ignore
        }
        return;
      }
      polling = true;
      try {
        const nextSig = await computeDirSignature(sessionId, dirPath);
        if (nextSig !== null && lastSig !== null && nextSig !== lastSig) {
          lastSig = nextSig;
          emitChange();
        } else if (lastSig === null && nextSig !== null) {
          lastSig = nextSig;
        }
      } finally {
        polling = false;
      }
    }, intervalMs);
  };

  const keepalive = setInterval(() => {
    safeWrite(': ping\n\n');
  }, 20000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (fsWatcher) {
      try {
        fsWatcher.close();
      } catch {
        // Ignore
      }
      fsWatcher = null;
    }
  };

  res.on('close', cleanup);

  safeWrite(`event: ready\ndata: ${JSON.stringify({ watching: true })}\n\n`);

  if (sessionId === LOCAL_SESSION_ID) {
    try {
      const resolved = resolveLocalWatchPath(dirPath);
      fsWatcher = fs.watch(resolved, { persistent: false }, () => {
        scheduleDebouncedChange();
      });
      fsWatcher.on('error', () => {
        try {
          fsWatcher?.close();
        } catch {
          // Ignore
        }
        fsWatcher = null;
        startPollingFallback(2500);
      });
    } catch {
      startPollingFallback(2500);
    }
  } else {
    // SFTP v3 has no push notify primitive; lightweight directory signature watch every 3s
    startPollingFallback(3000);
  }
}
