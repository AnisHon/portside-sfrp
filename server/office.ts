import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { OfficePreview } from '../src/shared/office.ts';

// In packaged builds the standalone worker lives next to server.cjs, outside the ASAR.
export function parseOffice(bytes: Buffer, extension: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const file = typeof __dirname === 'string'
    ? path.join(__dirname, 'officeWorker.cjs').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
    : path.resolve('server/officeWorker.cjs');
  return new Promise<OfficePreview | null>((resolve) => {
    const worker = new Worker(file, {
      execArgv: [],
      workerData: { bytes, extension },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, 20000);
    function finish(result: OfficePreview | null) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.off('exit', cancel);
      void worker.terminate();
      resolve(result);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    worker.once('message', finish);
    worker.once('error', cancel);
    worker.once('exit', cancel);
  });
}
