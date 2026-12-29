import test from 'node:test';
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
