import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { SessionInfo, TransferJob } from '../src/shared/types.ts';
import type { Checkpoint } from './transferFiles.ts';
import type { UploadedTempFile } from './transferManager.ts';
import { getSessionInfo, listActiveSessions } from './sessionManager.ts';
import { UPLOAD_RETENTION } from './uploadStorage.ts';

export interface TransferRecord {
  job: TransferJob;
  source?: string;
  target?: string;
  checkpoint?: Checkpoint;
  pendingCheckpoint?: Checkpoint;
  files?: UploadedTempFile[];
}

function identity(info: SessionInfo) {
  return info.type === 'local' ? 'local' :
    JSON.stringify([info.host, info.port, info.username, info.profileId, info.homeDir]);
}

export function endpoint(id?: string) {
  const info = id && getSessionInfo(id);
  return info ? identity(info) : undefined;
}

export function matchSession(key?: string, sessions = listActiveSessions()) {
  const matches = sessions.filter(s => s.status === 'connected' && identity(s) === key);
  return matches.length === 1 ? matches[0].sessionId : undefined;
}

export function validUpload(files?: UploadedTempFile[]) {
  const root = path.join(os.tmpdir(), 'portside-uploads');
  return Array.isArray(files) && files.length > 0 && files.every(file => {
    try {
      const dir = path.dirname(file.tempPath);
      if (path.dirname(dir) !== root || !/^job-\d+-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) ||
          !/^[a-f0-9]{32}$/.test(path.basename(file.tempPath)) || !fs.lstatSync(dir).isDirectory()) return false;
      const stat = fs.lstatSync(file.tempPath);
      return stat.isFile() && stat.size === file.size && stat.mtimeMs > Date.now() - UPLOAD_RETENTION &&
        (!process.getuid || stat.uid === process.getuid());
    } catch {
      return false;
    }
  });
}

// Persist only data, never a write grant, connection payload or callback.
export class TransferHistory {
  constructor(private dir = path.join(os.homedir(), '.config', 'portside-sftp', 'transfers')) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
      console.warn('Unable to create transfer history directory', err);
    }
  }

  load() {
    const records: TransferRecord[] = [];
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch (err) {
      console.warn('Unable to read transfer history', err);
      return records;
    }
    for (const file of names) {
      if (!/^xfer-[0-9a-f-]{36}\.json$/.test(file)) continue;
      try {
        const record: TransferRecord = JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf8'));
        const { job } = record;
        if (file !== job.id + '.json' || !['copy', 'move', 'download', 'upload'].includes(job.kind) ||
            typeof job.targetPath !== 'string' || typeof job.label !== 'string') continue;
        if (['queued', 'running', 'conflict', 'paused'].includes(job.status)) job.status = 'interrupted';
        if (job.sourcePaths && (!Array.isArray(job.sourcePaths) || job.sourcePaths.some(p => typeof p !== 'string'))) continue;
        if (job.backups && (!Array.isArray(job.backups) || job.backups.some(p => typeof p !== 'string'))) continue;
        if (record.checkpoint && typeof record.checkpoint.part !== 'string') delete record.checkpoint;
        delete job.conflict;
        job.speedBps = 0;
        job.etaSeconds = null;
        if (job.kind === 'download' || (job.kind === 'upload' && !validUpload(record.files))) {
          job.retryExpired = true;
          job.temporaryBytes = 0;
        }
        records.push(record);
      } catch {
        console.warn('Unable to load transfer record', file);
      }
    }
    return records;
  }

  save({ job, source, target, checkpoint, pendingCheckpoint, files }: TransferRecord) {
    const dest = path.join(this.dir, job.id + '.json');
    const tmp = dest + '.' + crypto.randomUUID();
    try {
      fs.writeFileSync(tmp, JSON.stringify({ job, source, target, checkpoint, pendingCheckpoint, files }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, dest);
    } catch (err) {
      console.warn('Unable to save transfer', err);
      try { fs.rmSync(tmp, { force: true }); } catch { /* Storage may be read-only. */ }
    }
  }

  remove(id: string) {
    try {
      fs.rmSync(path.join(this.dir, id + '.json'), { force: true });
    } catch (err) {
      console.warn('Unable to remove transfer record', err);
    }
  }
}
