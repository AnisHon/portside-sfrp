import { setTimeout as delay } from 'node:timers/promises';
import type { FileOpenPreferences } from '../src/shared/types.ts';
import { defaultPreferences } from '../src/shared/preferences.ts';

export class TransferQueue {
  private limit: number = defaultPreferences.transferConcurrency;
  private rate = 0;
  private nextByteAt = 0;
  private active = new Set<TransferSlot>();
  private pending = new Map<TransferSlot, () => void>();

  configure(prefs: FileOpenPreferences) {
    this.limit = prefs.transferConcurrency ?? defaultPreferences.transferConcurrency;
    this.rate = (prefs.bandwidthKiB ?? 0) * 1024;
    this.drain();
  }

  private drain() {
    for (const [slot, enter] of this.pending) {
      if (this.active.size >= this.limit) break;
      if (slot.paused) continue;
      this.pending.delete(slot);
      this.active.add(slot);
      enter();
    }
  }

  acquire(slot: TransferSlot) {
    if (this.active.has(slot)) return Promise.resolve();
    return new Promise<void>(resolve => {
      this.pending.set(slot, resolve);
      this.drain();
    });
  }

  release(slot: TransferSlot, finished = false) {
    this.active.delete(slot);
    if (finished) {
      this.pending.get(slot)?.();
      this.pending.delete(slot);
    }
    this.drain();
  }

  // Share one clock across streams. Small reservations prevent a slow job
  // from blocking other jobs or spending its entire budget while paused.
  async throttle(slot: TransferSlot, bytes: number) {
    while (bytes > 0 && this.rate) {
      await slot.ready();
      if (!this.rate) return;
      const chunk = Math.min(bytes, Math.ceil(this.rate / 20));
      const now = performance.now();
      this.nextByteAt = Math.max(now, this.nextByteAt) + chunk * 1000 / this.rate;
      bytes -= chunk;
      await delay(this.nextByteAt - now, undefined, { signal: slot.signal });
    }
  }
}

export class TransferSlot {
  paused = false;
  private waiting?: Promise<void>;
  private closed = false;

  constructor(private queue: TransferQueue, readonly signal: AbortSignal, private entered: () => void) {
    signal.addEventListener('abort', () => this.finish(), { once: true });
  }

  async ready(): Promise<void> {
    do {
      this.signal.throwIfAborted();
      if (this.closed) throw new Error('Transfer ended');
      this.waiting ??= this.queue.acquire(this).finally(() => { this.waiting = undefined; });
      await this.waiting;
      this.signal.throwIfAborted();
      if (this.closed) throw new Error('Transfer ended');
    } while (this.paused);
    this.entered();
  }

  async checkpoint(bytes = 0) {
    await this.ready();
    if (bytes) await this.queue.throttle(this, bytes);
    await this.ready();
  }

  pause() {
    this.paused = true;
    this.queue.release(this);
  }

  resume() {
    this.paused = false;
    this.queue.release(this);
  }

  finish() {
    this.closed = true;
    this.queue.release(this, true);
  }
}
