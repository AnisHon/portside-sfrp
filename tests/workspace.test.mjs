import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { sortEntries } from '../src/utils/format.ts';
import { gridColumns, gridHits, viewportRange } from '../src/components/workspace/viewport.ts';
import { createRefreshQueue } from '../src/components/workspace/refreshQueue.ts';
import { recordDuration, timings } from '../src/utils/diagnostics.ts';

test('natural sorting preserves directories first and resolves size ties', () => {
  const files = ['item10', 'Item2', 'folder'].map(name => ({
    name, size: 1, kind: name === 'folder' ? 'directory' : 'file',
  }));
  for (const field of ['name', 'size']) {
    assert.deepEqual(sortEntries(files, field, 'asc').map(f => f.name), ['folder', 'Item2', 'item10']);
  }
});

test('grid window covers fractional scrolling, last row and directory shrink', () => {
  const cols = gridColumns(500);
  assert.equal(cols, 4);
  for (let offset = 0; offset < 38000; offset += 19.5) {
    const range = viewportRange(1201, cols, 128, 600, Math.floor(offset / 256) * 256);
    assert.ok(range.before <= offset);
    assert.ok(range.to >= Math.min(1201, Math.ceil((offset + 600) / 128) * cols));
    assert.ok(range.to - range.from <= 44);
    assert.equal(range.before + range.after + Math.ceil((range.to - range.from) / cols) * 128, 301 * 128);
  }
  assert.deepEqual(viewportRange(2, 1, 36, 600, 40000), { from: 0, to: 2, before: 0, after: 0 });
});

test('marquee includes offscreen rows and excludes grid gaps', () => {
  const hits = gridHits(1200, 4, 500, { top: 0, bottom: 12800, left: 15, right: 20 });
  assert.equal(hits.length, 100);
  assert.equal(hits.at(-1), 396);
  assert.deepEqual(gridHits(1200, 4, 500, { top: 134, bottom: 138, left: 15, right: 20 }), []);
});

test('a burst during loading queues one silent refresh and cancellation drops pending work', async () => {
  const calls = [];
  const queue = createRefreshQueue(async silent => { calls.push(silent); }, 1);
  const read = queue.run(false);
  for (let i = 0; i < 20; i++) queue.schedule();
  await read;
  await wait(20);
  queue.schedule();
  queue.cancel();
  await wait(10);
  assert.deepEqual(calls, [false, true]);
});

test('timing snapshots are bounded', () => {
  for (let i = 1; i <= 150; i++) recordDuration('directorySort', i);
  assert.deepEqual(timings().directorySort, { count: 100, medianMs: 100, p95Ms: 145, maxMs: 150 });
});
