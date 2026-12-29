import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { isDatabase } from '../src/shared/office.ts';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { OfficePreview } from '../src/shared/office.ts';

// In packaged builds the standalone worker lives next to server.cjs, outside the ASAR.
export async function parseOffice(bytes: Buffer, extension: string, signal?: AbortSignal) {
  if (!isDatabase(extension)) return parse(bytes, extension, signal);
  if (bytes.subarray(0, 16).toString() !== 'SQLite format 3\0') return null;
  const folder = await mkdtemp(path.join(os.tmpdir(), 'portside-db-'));
  try {
    const snapshot = path.join(folder, 'snapshot.db');
    await writeFile(snapshot, bytes, { mode: 0o600, signal });
    return await parse(Buffer.alloc(0), extension, signal, snapshot);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

function parse(bytes: Buffer, extension: string, signal?: AbortSignal, snapshot?: string) {
  signal?.throwIfAborted();
  const file = typeof __dirname === 'string'
    ? path.join(__dirname, 'officeWorker.cjs').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
    : path.resolve('server/officeWorker.cjs');
  return new Promise<OfficePreview | null>((resolve) => {
    const worker = new Worker(file, {
      execArgv: [],
      workerData: { bytes, extension, snapshot },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, 20000);
    function finish(result: OfficePreview | null) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.off('exit', cancel);
      void worker.terminate().then(() => resolve(result), () => resolve(null));
    }
    signal?.addEventListener('abort', cancel, { once: true });
    worker.once('message', finish);
    worker.once('error', cancel);
    worker.once('exit', cancel);
  });
}
