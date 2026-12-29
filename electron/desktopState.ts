import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function saveJson(file: string, data: unknown) {
  const tmp = file + '.' + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function readJson(file: string) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

type Storage = Pick<Electron.SafeStorage, 'encryptStringAsync' | 'decryptStringAsync'>;

// Replace the old key only after reading and decrypting the staged bytes.
export async function desktopKey(dir: string, storage: Storage | null) {
  const file = path.join(dir, '.vault.key');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let prior: string | undefined;
  try {
    prior = fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const wrapped = prior?.startsWith('os1:');
  if (!storage) {
    if (wrapped) throw new Error('Unlock the system keychain to open Portside SFTP.');
    return;
  }
  const key = wrapped ? (await storage.decryptStringAsync(Buffer.from(prior!.slice(4), 'base64'))).result
    : prior ?? crypto.randomBytes(32).toString('hex');
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('Invalid vault key');
  if (!wrapped) {
    const tmp = file + '.' + crypto.randomUUID();
    try {
      fs.writeFileSync(tmp, 'os1:' + (await storage.encryptStringAsync(key)).toString('base64'), { flag: 'wx', mode: 0o600, flush: true });
      const check = fs.readFileSync(tmp, 'utf8').slice(4);
      if ((await storage.decryptStringAsync(Buffer.from(check, 'base64'))).result !== key) throw new Error('Keychain verification failed');
      if (prior) fs.renameSync(tmp, file);
      else fs.linkSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return key;
}

export function logEvent(dir: string, event: 'start' | 'backend-exit' | 'renderer-exit' | 'update-error' | 'ready' | 'keychain-unavailable',
  code?: number) {
  try {
    const file = path.join(dir, 'desktop.log');
    if (fs.existsSync(file) && fs.statSync(file).size >= 512 * 1024) fs.renameSync(file, file + '.1');
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), event, code }) + '\n', { mode: 0o600 });
  } catch { /* Diagnostics must not block startup. */ }
}
