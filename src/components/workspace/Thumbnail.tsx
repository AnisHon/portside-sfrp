import { useEffect, useState } from 'react';
import type { FileEntry } from '../../shared/types';
import { FileIcon } from './FileIcon';

const cache = new Map<string, string>();

async function thumbnail(url: string, signal: AbortSignal) {
  const res = await fetch(url, { signal });
  if (!res.ok || Number(res.headers.get('content-length')) > 4194304) throw new Error();
  const image = await createImageBitmap(await res.blob());
  try {
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 80 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp');
  } finally {
    image.close();
  }
}

export function Thumbnail({ sessionId, entry, className }: { sessionId: string; entry: FileEntry; className: string }) {
  const url = '/api/fs/stream?' + new URLSearchParams({ sessionId, path: entry.path });
  const key = url + ':' + entry.mtime + ':' + entry.size;
  const [ready, setReady] = useState('');
  const enabled = entry.kind === 'file' && entry.size <= 4194304 && /^(png|jpe?g|gif|webp)$/i.test(entry.extension);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const cached = cache.get(key);
    const timer = setTimeout(async () => {
      try {
        const data = cached ?? await thumbnail(url, controller.signal);
        if (controller.signal.aborted) return;
        cache.delete(key);
        cache.set(key, data);
        if (cache.size > 160) cache.delete(cache.keys().next().value!);
        setReady(key);
      } catch { /* Keep the icon for unavailable images. */ }
    }, cached ? 0 : 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, url, key]);
  const src = ready === key && cache.get(key);
  return src ? <img alt="" draggable={false} className="mb-2 size-9 object-contain" src={src} />
    : <FileIcon entry={entry} size={36} className={className} />;
}
