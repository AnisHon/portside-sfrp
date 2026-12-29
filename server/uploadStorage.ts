import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const UPLOAD_RETENTION = 24 * 60 * 60 * 1000;

function active(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function createUploadDirectory(root = path.join(os.tmpdir(), 'portside-uploads')) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('上传临时目录不可用');
  }
  const cutoff = Date.now() - UPLOAD_RETENTION;
  function prune(file: string) {
    if (/^[a-f0-9]{32}$/.test(path.basename(file)) && fs.lstatSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    try {
      if (entry.isFile()) prune(file);
      const owner = /^job-(\d+)-[A-Za-z0-9]{6}$/.exec(entry.name);
      if (!entry.isDirectory() || !owner || active(Number(owner[1]))) continue;
      for (const name of fs.readdirSync(file)) prune(path.join(file, name));
      if (!fs.readdirSync(file).length) fs.rmdirSync(file);
    } catch {
      // Another instance may have already removed this entry.
    }
  }
  return fs.mkdtempSync(path.join(root, 'job-' + process.pid + '-'));
}
