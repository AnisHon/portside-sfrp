import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Readable } from 'node:stream';
import { pathsFor, publish, stageFile } from '../server/transferFiles.ts';
import { startUploadBatchJob, listTransfers, startCopyOrMoveJob, cancelTransfer, resolveTransferConflict, trackStreamDownloadJob, retryTransfer } from '../server/transferManager.ts';
import { claimWriteGrant, prepareWriteAuthorization, issueWriteGrant, runWithWriteGrant } from '../server/safetyLock.ts';
import { statPath, joinSessionPath, connectSshSession, resolveHostKeyChallenge, disconnectSession } from '../server/sessionManager.ts';

async function authorize(params) {
  const { sourceSessionId, sourcePaths, targetSessionId: sessionId, targetDir, mode: operation } = params;
  const prep = await prepareWriteAuthorization({ sourceSessionId, paths: sourcePaths, sessionId, targetDir, operation },
    { statPath, joinPath: joinSessionPath, getSessionLabel: id => id, getSessionHomeDir: () => undefined });
  assert.equal(prep.blocked, false, prep.blockedReason);
  const { token } = issueWriteGrant(prep.prepareId);
  return claimWriteGrant({ token, sessionId, sourceSessionId, expectedOperation: operation,
    expectedPaths: sourcePaths, expectedTargetDir: targetDir });
}

async function start(params) {
  return startCopyOrMoveJob(params, await authorize(params));
}

async function until(job, status = 'completed') {
  for (let i = 0; i < 500 && job.status !== status && job.status !== 'failed'; i++) await wait(10);
  assert.equal(job.status, status, job.error);
  await wait(10);
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portside-check-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, '报告 1.txt');
  const targetDir = path.join(root, 'out');
  await fs.mkdir(targetDir);
  await fs.writeFile(source, 'new');
  const dest = path.join(targetDir, path.basename(source));
  await fs.writeFile(dest, 'old');
  const params = { sourceSessionId: 'local', sourcePaths: [source], targetSessionId: 'local', targetDir, mode: 'copy' };
  return { root, source, dest, targetDir, params };
}

import { compareTrees, applyChanges, organize } from '../server/fileTools.ts';
import { renamePairs, searchFilter } from '../src/shared/fileTools.ts';

async function batch(targetSessionId, pairs) {
  const grant = await authorize({ mode: 'organize', targetSessionId, sourcePaths: pairs.flatMap(p => [p.from, p.to]) });
  return runWithWriteGrant(grant, () => organize(targetSessionId, pairs));
}

test('rename preview, filters, trash and undo preserve contents', async t => {
  const { source, root } = await fixture(t);
  const entry = await statPath('local', source);
  assert.ok(searchFilter('type:file ext:txt,js size<1kb 报告')(entry));
  assert.ok(!searchFilter('size>1mb')(entry));
  const pairs = renamePairs([entry], '{n}-{name}{ext}', '报告', 'file');
  assert.equal(pairs[0].to, path.join(root, '001-file 1.txt'));
  await batch('local', await batch('local', pairs));
  pairs[0].to = path.join(root, '.portside-trash', 'test');
  const undo = await batch('local', pairs);
  assert.equal(await fs.readFile(pairs[0].to, 'utf8'), 'new');
  await batch('local', undo);
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
});

test('sync protects both sides after preview and keeps destination-only items', async t => {
  const { root, dest, targetDir, params } = await fixture(t);
  const left = { sessionId: 'local', path: path.join(root, 'in') };
  const right = { sessionId: 'local', path: targetDir };
  const signal = new AbortController().signal;
  await fs.mkdir(left.path);
  const from = path.join(left.path, path.basename(dest));
  await fs.writeFile(from, 'new');
  await fs.writeFile(path.join(targetDir, 'other'), 'keep');
  const compare = () => compareTrees(left, right, signal);
  const changes = await compare();
  const apply = async rows => runWithWriteGrant(await authorize({ ...params,
    sourcePaths: rows.filter(r => r.action === 'add' || r.action === 'update').map(r => r.source) }),
    () => applyChanges(left, right, rows, signal));
  await fs.writeFile(from, 'abc');
  await assert.rejects(apply(changes));
  await fs.writeFile(from, 'new');
  await fs.writeFile(dest, 'xyz');
  await assert.rejects(apply(changes));
  assert.equal(await fs.readFile(dest, 'utf8'), 'xyz');
  await fs.mkdir(path.join(left.path, 'sub'));
  await fs.writeFile(path.join(left.path, 'sub', 'file'), 'nested');
  await apply(await compare());
  assert.equal(await fs.readFile(dest, 'utf8'), 'new');
  assert.deepEqual((await compare()).map(row => row.action), ['keep']);
  await assert.rejects(compareTrees(left, left, signal));
  if (process.platform !== 'win32') {
    await fs.writeFile(path.join(left.path, 'sub', 'new'), 'test');
    const pending = await compare();
    const sibling = path.join(root, 'sibling');
    await fs.rename(path.join(targetDir, 'sub'), sibling);
    await fs.symlink(sibling, path.join(targetDir, 'sub'));
    await assert.rejects(apply(pending), /父目录/);
    await assert.rejects(fs.stat(path.join(sibling, 'new')), { code: 'ENOENT' });
  }
});

test('Windows drive and UNC basenames use the source filesystem', () => {
  for (const p of ['C:\\中文\\file 1.txt', '\\\\server\\share\\file 1.txt']) {
    assert.equal(pathsFor('local', path.win32).basename(p), 'file 1.txt');
  }
  assert.equal(pathsFor('sftp', path.win32).basename('/文件/a'), 'a');
});

test('interrupted writes keep original contents and clean up staging', async t => {
  const { dest, params, targetDir } = await fixture(t);
  for (const reason of ['ENOSPC', 'EACCES', 'cancel', 'short']) {
    const abort = new AbortController();
    const input = async function* () {
      yield Buffer.from('abc');
      if (reason === 'cancel') abort.abort();
      else if (reason !== 'short') throw new Error(reason);
    };
    await assert.rejects(runWithWriteGrant(await authorize(params), async () =>
      stageFile('local', dest, await statPath('local', dest), 10, () => Readable.from(input()), abort.signal, () => {})));
    assert.equal(await fs.readFile(dest, 'utf8'), 'old');
    assert.deepEqual(await fs.readdir(targetDir), [path.basename(dest)]);
  }
});

test('overwrite, keep both, and cancel at conflict', async t => {
  const { params, dest, targetDir } = await fixture(t);
  const job = await start(params);
  await until(job, 'conflict');
  cancelTransfer(job.id);
  await wait(25);
  assert.equal(job.status, 'cancelled');
  assert.equal(await fs.readFile(dest, 'utf8'), 'old');
  assert.ok(retryTransfer(job.id, await authorize(params)));
  await until(job, 'conflict');
  resolveTransferConflict(job.id, 'rename', false);
  await until(job);
  assert.equal(await fs.readFile(path.join(targetDir, '报告 1 (1).txt'), 'utf8'), 'new');
  await until(await start({ ...params, conflictPolicy: 'overwrite' }));
  assert.equal(await fs.readFile(dest, 'utf8'), 'new');
});

test('cancelled downloads stay cancelled after late callbacks', () => {
  const d = trackStreamDownloadJob({ sourceSessionId: 'local', sourcePath: 'test', label: 'test', totalBytes: 100 });
  cancelTransfer(d.job.id);
  d.addBytes(100);
  d.complete();
  d.fail('late');
  assert.equal(d.job.status, 'cancelled');
  assert.equal(d.job.bytesTransferred, 0);
  assert.ok(d.signal.aborted);
});

test('isolated SFTP move preserves skipped and newly created files in both directions', async t => {
  const { root, source, targetDir, params } = await fixture(t);
  const previous = { ...process.env };
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = root;
  const sb = await import('../server/sandboxSftp.ts?' + Date.now());
  t.after(async () => { await sb.stopSandboxSftpServer();
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    } });
  const server = await sb.startSandboxSftpServer();
  assert.equal(path.dirname(server.rootDir), root);
  async function connect(id) {
    const login = await connectSshSession({ name: 'test', host: server.host, port: server.port,
      username: server.username, password: sb.getSandboxInternalPassword(), authMethod: 'password' }, id);
    const { session } = login.status === 'connected' ? login :
      await resolveHostKeyChallenge(login.challenge.challengeId, true, false);
    return session;
  }
  const session = await connect();
  t.after(() => disconnectSession(session.sessionId));
  const remote = path.join(server.rootDir, 'out');
  await fs.mkdir(remote);
  const name = path.basename(source);
  const remoteFile = path.join(remote, name);
  await fs.writeFile(remoteFile, 'old');
  const move = { ...params, mode: 'move', targetSessionId: session.sessionId, targetDir: '/out' };
  const copy = { ...move, mode: 'copy' };
  // An external editor must not replace content changed after the preview.
  const target = '/out/' + name;
  const localDir = path.join(root, 'sync');
  await fs.mkdir(localDir);
  await fs.writeFile(path.join(localDir, name), 'sync');
  const left = { sessionId: 'local', path: localDir };
  const right = { sessionId: session.sessionId, path: '/out' };
  const signal = new AbortController().signal;
  const plan = await compareTrees(left, right, signal);
  await runWithWriteGrant(await authorize({ ...copy, sourcePaths: plan.map(c => c.source) }),
    () => applyChanges(left, right, plan, signal));
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'sync');
  assert.deepEqual(await compareTrees(left, right, signal), []);
  await fs.writeFile(remoteFile, 'old');
  const remoteEntry = await statPath(session.sessionId, target);
  const restore = await batch(session.sessionId, [{ from: target, to: '/out/.portside-trash/tmp',
    size: remoteEntry.size, mtime: remoteEntry.mtime }]);
  await batch(session.sessionId, restore);
  await fs.rmdir(path.join(remote, '.portside-trash'));
  const edit = { mode: 'write', targetSessionId: session.sessionId, sourcePaths: [target] };
  const write = async original => runWithWriteGrant(await authorize(edit), async () =>
    stageFile(session.sessionId, target, await statPath(session.sessionId, target), 4,
      () => Readable.from([Buffer.from('edit')]), new AbortController().signal, () => {}, undefined,
      createHash('sha256').update(original).digest('hex')));
  await assert.rejects(write('stale'), /EDIT_CONFLICT/);
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(remote), [name]);
  await write('old');
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'edit');
  await fs.writeFile(remoteFile, 'old');
  const partialName = '.portside-' + crypto.randomUUID() + '.part';
  const partial = path.join(remote, partialName);
  await fs.writeFile(partial, 'ne');
  const sourceStat = await statPath('local', source);
  const checkpoint = { source, destination: '/out/' + name, mtime: sourceStat.mtime,
    size: sourceStat.size, part: '/out/' + partialName };
  const resumed = startCopyOrMoveJob({ ...copy, conflictPolicy: 'overwrite' }, await authorize(copy),
    { job: { id: 'xfer-' + crypto.randomUUID() }, checkpoint });
  await until(resumed);
  assert.equal(resumed.resumedBytes, 2);
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'new');
  await fs.writeFile(remoteFile, 'old');
  const interrupted = await start(copy);
  await until(interrupted, 'conflict');
  disconnectSession(session.sessionId);
  resolveTransferConflict(interrupted.id, 'overwrite', false);
  await until(interrupted, 'failed');
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'old');
  await connect(session.sessionId);
  assert.ok(retryTransfer(interrupted.id, await authorize(copy)));
  await until(interrupted, 'conflict');
  resolveTransferConflict(interrupted.id, 'overwrite', false);
  await until(interrupted);
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'new');
  await until(await start({ ...params, sourceSessionId: session.sessionId, sourcePaths: ['/out/' + name],
    conflictPolicy: 'overwrite' }));
  assert.equal(await fs.readFile(path.join(targetDir, name), 'utf8'), 'new');
  await fs.writeFile(remoteFile, 'old');
  const cancelled = await start(move);
  await until(cancelled, 'conflict');
  cancelTransfer(cancelled.id);
  await wait(25);
  assert.equal(cancelled.status, 'cancelled');
  const changed = path.join(root, 'changed.txt');
  await fs.writeFile(changed, 'abc');
  const modified = await start({ ...move, sourcePaths: [changed, source] });
  await until(modified, 'conflict');
  await fs.writeFile(changed, 'xyz');
  resolveTransferConflict(modified.id, 'skip', false);
  await until(modified, 'failed');
  assert.equal(await fs.readFile(changed, 'utf8'), 'xyz');
  assert.equal(await fs.readFile(path.join(remote, 'changed.txt'), 'utf8'), 'abc');
  await fs.unlink(path.join(remote, 'changed.txt'));
  const skip = await start({ ...move, conflictPolicy: 'skip' });
  await until(skip);
  assert.equal(skip.skipped, 1);
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'old');
  await until(await start({ ...move, conflictPolicy: 'overwrite' }));
  await assert.rejects(fs.stat(source), { code: 'ENOENT' });
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'new');
  const back = { sourceSessionId: session.sessionId, sourcePaths: ['/out'], mode: 'move', targetSessionId: 'local', targetDir: root };
  const job = await start(back);
  await until(job, 'conflict');
  resolveTransferConflict(job.id, 'merge', false);
  await until(job, 'conflict');
  await fs.writeFile(path.join(remote, 'later'), 'created during transfer');
  resolveTransferConflict(job.id, 'overwrite', false);
  await until(job);
  assert.equal(await fs.readFile(path.join(targetDir, name), 'utf8'), 'new');
  assert.deepEqual(await fs.readdir(remote), ['later']);
});

test('directory replacement rolls back on rename failure and keeps a backup on success', async t => {
  const { root, targetDir, params } = await fixture(t);
  const source = path.join(root, 'folder');
  const dest = path.join(targetDir, 'folder');
  await fs.mkdir(source);
  await fs.mkdir(dest);
  await fs.writeFile(path.join(dest, 'old'), 'old');
  const move = { ...params, sourcePaths: [source], mode: 'move' };
  await assert.rejects(runWithWriteGrant(await authorize(move), async () => {
    const original = await statPath('local', dest);
    await fs.rmdir(source);
    await publish('local', source, dest, original, new AbortController().signal);
  }));
  assert.equal(await fs.readFile(path.join(dest, 'old'), 'utf8'), 'old');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'new'), 'new');
  const job = await start(move);
  await until(job, 'conflict');
  assert.ok(job.conflict.canReplace);
  resolveTransferConflict(job.id, 'overwrite', false);
  await until(job);
  assert.deepEqual(await fs.readdir(dest), ['new']);
  assert.equal(await fs.readFile(path.join(job.backups[0], 'old'), 'utf8'), 'old');
});

test('upload cleanup ignores active jobs, unknown files and recent uploads', async t => {
  const { createUploadDirectory } = await import('../server/uploadStorage.ts');
  const { root } = await fixture(t);
  const live = createUploadDirectory(root);
  const dead = path.join(root, 'job-2147483647-abcdef');
  await fs.mkdir(dead);
  const name = 'a'.repeat(32);
  for (const dir of [live, dead, root]) {
    const file = path.join(dir, name);
    await fs.writeFile(file, 'data');
    await fs.utimes(file, 1, 1);
  }
  await fs.writeFile(path.join(dead, 'b'.repeat(32)), 'data');
  await fs.writeFile(path.join(dead, 'unrelated'), 'data');
  createUploadDirectory(root);
  assert.deepEqual(await fs.readdir(live), [name]);
  assert.deepEqual((await fs.readdir(dead)).sort(), ['b'.repeat(32), 'unrelated']);
  await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' });
});

test('HTTP cancellation closes both file and archive responses', async t => {
  const { source } = await fixture(t);
  await fs.truncate(source, 64 * 1024 * 1024);
  const { default: express } = await import('express');
  const { registerDownloadRoutes } = await import('../server/routes/downloads.ts');
  const app = express();
  app.use(express.json());
  registerDownloadRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/fs/';
  for (const archive of [false, true]) {
    const res = archive
      ? await fetch(url + 'download-archive', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'local', paths: [source] }), signal: AbortSignal.timeout(5000) })
      : await fetch(url + 'stream?download=1&path=' + encodeURIComponent(source), { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200);
    const job = listTransfers().find(j => j.kind === 'download' && j.status === 'running');
    assert.ok(cancelTransfer(job.id));
    await assert.rejects(res.arrayBuffer(), { name: 'TypeError' });
    assert.equal(job.status, 'cancelled');
  }
});

test('failed upload retains input for retry and removes it after success', async t => {
  const { source, dest, targetDir } = await fixture(t);
  const params = { targetSessionId: 'local', targetDir, mode: 'upload', conflictPolicy: 'overwrite',
    files: [{ tempPath: source, relativePath: path.basename(source), size: 4 }] };
  const job = startUploadBatchJob(params, await authorize(params));
  await until(job, 'failed');
  assert.equal(await fs.readFile(dest, 'utf8'), 'old');
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  await fs.appendFile(source, '!');
  assert.ok(retryTransfer(job.id, await authorize(params)));
  await until(job);
  assert.equal(await fs.readFile(dest, 'utf8'), 'new!');
  await assert.rejects(fs.stat(source), { code: 'ENOENT' });
});

test('paused jobs yield their slot and queued cancellation does not leak capacity', async () => {
  const { TransferSlot, TransferQueue } = await import('../server/transferQueue.ts');
  const queue = new TransferQueue();
  queue.configure({ transferConcurrency: 1 });
  const controllers = [new AbortController(), new AbortController(), new AbortController()];
  const order = [];
  const [a, b, c] = controllers.map((ctrl, i) => new TransferSlot(queue, ctrl.signal, () => order.push(i)));
  await a.ready();
  const waiting = b.ready();
  const cancelled = c.ready();
  assert.deepEqual(order, [0]);
  controllers[2].abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  a.pause();
  const resumed = a.ready();
  await waiting;
  assert.deepEqual(order, [0, 1]);
  a.resume();
  b.finish();
  await resumed;
  assert.deepEqual(order, [0, 1, 0]);
  a.finish();
});

test('bandwidth cap is shared by concurrent streams', async () => {
  const { TransferSlot, TransferQueue } = await import('../server/transferQueue.ts');
  const queue = new TransferQueue();
  queue.configure({ transferConcurrency: 2, bandwidthKiB: 10 });
  const slots = [1, 2].map(() => new TransferSlot(queue, new AbortController().signal, () => {}));
  const start = performance.now();
  await Promise.all(slots.map(slot => slot.checkpoint(1024)));
  assert.ok(performance.now() - start >= 175);
  slots.forEach(slot => slot.finish());
});

test('pause, resume and cancel are restricted to live jobs', async () => {
  const { setPaused } = await import('../server/transferManager.ts');
  const tracker = trackStreamDownloadJob({ sourceSessionId: 'local', sourcePath: 'a', label: 'a', totalBytes: 9 });
  const { id } = tracker.job;
  await tracker.wait();
  assert.ok(setPaused(id, true));
  assert.equal(setPaused(id, true), false);
  let done = false;
  const blocked = tracker.wait().then(() => { done = true; });
  await wait(15);
  assert.equal(done, false);
  assert.ok(setPaused(id, false));
  await blocked;
  assert.equal(tracker.job.status, 'running');
  assert.ok(setPaused(id, true));
  const pending = tracker.wait();
  cancelTransfer(id);
  await assert.rejects(pending);
  assert.equal(setPaused(id, false), false);
  assert.equal(tracker.job.status, 'cancelled');
});

test('recovery only binds a unique matching remote identity', async () => {
  const { matchSession } = await import('../server/transferRecovery.ts');
  const sess = { sessionId: 'new', host: 'host', port: 22, username: 'alice', profileId: 'abc', homeDir: '/home', status: 'connected' };
  const key = JSON.stringify(['host', 22, 'alice', 'abc', '/home']);
  assert.equal(matchSession(key, [sess]), 'new');
  assert.equal(matchSession(key, [sess, sess]), undefined);
  assert.equal(matchSession(key, [{ ...sess, username: 'other' }]), undefined);
  assert.equal(matchSession(key, [{ ...sess, status: 'disconnected' }]), undefined);
});

test('restart requires fresh authorization and only reuses a matching prefix', async t => {
  const { TransferHistory } = await import('../server/transferRecovery.ts');
  const { restoreTransfers, getTransferRetryMeta } = await import('../server/transferManager.ts');
  const { root, source, targetDir, params, dest } = await fixture(t);
  const store = new TransferHistory(path.join(root, 'state'));
  await fs.writeFile(source, '0123456789');
  const stat = await statPath('local', source);
  for (const prefix of ['0123', '0000']) {
    const id = 'xfer-' + crypto.randomUUID();
    const part = path.join(targetDir, '.portside-' + crypto.randomUUID() + '.part');
    await fs.writeFile(part, prefix);
    const job = { id, kind: 'copy', label: 'file', sourcePaths: [source], targetPath: targetDir, status: 'paused' };
    store.save({ job, source: 'local', target: 'local', token: 'not-persisted',
      checkpoint: { part, source, destination: dest, size: stat.size, mtime: stat.mtime } });
    const raw = await fs.readFile(path.join(root, 'state', id + '.json'), 'utf8');
    assert.ok(!raw.includes('not-persisted'));
    restoreTransfers(store);
    assert.equal(listTransfers().find(j => j.id === id).status, 'interrupted');
    assert.equal(getTransferRetryMeta(id).sessionId, 'local');
    assert.deepEqual(await fs.readFile(part, 'utf8'), prefix);
    assert.ok(retryTransfer(id, await authorize(params)));
    const resumed = listTransfers().find(j => j.id === id);
    await until(resumed, 'conflict');
    resolveTransferConflict(id, 'overwrite', false);
    await until(resumed);
    assert.equal(resumed.verifiedFiles, 1);
    assert.equal(resumed.resumedBytes ?? 0, prefix === '0123' ? 4 : 0);
    assert.equal(resumed.bytesTransferred, 10);
    assert.equal(await fs.readFile(dest, 'utf8'), '0123456789');
    if (prefix === '0000') assert.equal(await fs.readFile(part, 'utf8'), prefix);
    else await assert.rejects(fs.stat(part), { code: 'ENOENT' });
    assert.equal(store.load().find(x => x.job.id === id).job.status, 'completed');
  }
});
