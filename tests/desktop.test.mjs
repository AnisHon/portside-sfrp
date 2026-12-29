import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { desktopKey, logEvent } from '../electron/desktopState.ts';
import { exportProfiles, parseProfiles } from '../src/shared/profiles.ts';
import { makeTab, restoreLayout, snapshotLayout } from '../src/components/workspace/layout.ts';
import { desktopSession } from '../server/desktopSession.ts';

function temporary(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'portside-desktop-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('key migration verifies a round trip before replacing the original', async t => {
  const dir = temporary(t);
  const file = path.join(dir, '.vault.key');
  const key = 'a'.repeat(64);
  fs.writeFileSync(file, key);
  const storage = {
    encryptStringAsync: async () => Buffer.from('opaque'),
    decryptStringAsync: async () => ({ result: key }),
  };
  await assert.rejects(desktopKey(dir, { ...storage, decryptStringAsync: async () => ({ result: 'bad' }) }));
  assert.equal(fs.readFileSync(file, 'utf8'), key);
  assert.equal(await desktopKey(dir, storage), key);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
  await assert.rejects(desktopKey(dir, null));
  assert.equal(await desktopKey(dir, storage), key);
  assert.deepEqual(fs.readdirSync(dir), ['.vault.key']);
});

test('logs rotate without copying extra arguments into the diagnostic record', t => {
  const dir = temporary(t);
  const file = path.join(dir, 'desktop.log');
  fs.writeFileSync(file, 'x'.repeat(512 * 1024));
  logEvent(dir, 'ready', 0, 'credential');
  assert.ok(fs.existsSync(file + '.1'));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['at', 'event', 'code']);
});

test('profile export and import omit private fields and reject malformed batches', () => {
  const profile = { id: 'test', name: 'demo', host: 'localhost', username: 'test', port: 22, authMethod: 'key',
    password: 'private', privateKey: 'private', identityFile: 'private', favorite: true, group: 'DEV' };
  const exported = exportProfiles([profile]);
  assert.ok(!JSON.stringify(exported).includes('private'));
  const [clean] = parseProfiles({ version: 1, connections: [profile] });
  assert.equal(clean.group, 'DEV');
  assert.ok(clean.favorite);
  assert.ok(!('privateKey' in clean));
  assert.throws(() => parseProfiles({ version: 1, connections: [profile, { ...profile, port: -1 }] }));
});

test('layout restores saved remotes without live IDs, search data or unsaved sessions', () => {
  const first = makeTab('local', '/tmp');
  const second = makeTab('ephemeral', '/remote', { viewMode: 'grid' });
  second.searchQuery = 'sensitive';
  const state = snapshotLayout([first, second, makeTab('unknown', '/')], second.id, first, true,
    [{ sessionId: 'ephemeral', profileId: 'profile' }]);
  assert.ok(!/ephemeral|sensitive/.test(JSON.stringify(state)));
  const result = restoreLayout(state, [{ id: 'profile' }], []);
  assert.equal(result.tabs.length, 2);
  assert.equal(result.tabs[1].sessionId, 'restore:profile');
  assert.equal(result.active, result.tabs[1].id);
  assert.ok(result.split);
  assert.equal(restoreLayout(state, [], []).tabs.length, 1);
  assert.equal(restoreLayout({ version: 2 }, [], []), null);
});

test('desktop requests require matching host, origin and per-launch session', () => {
  const auth = desktopSession('a'.repeat(64));
  const host = '127.0.0.1:3000';
  function check(token, origin, authority = host) {
    let result;
    const headers = { host: authority, origin, 'x-portside-session': token };
    auth({ headers, get: k => headers[k], socket: { localPort: 3000 } },
      { status: code => ({ end: () => { result = code; } }) }, () => { result = 200; });
    return result;
  }
  assert.equal(check('a'.repeat(64), 'http://' + host), 200);
  assert.equal(check(undefined), 403);
  assert.equal(check('b'.repeat(64)), 403);
  assert.equal(check('a'.repeat(64), 'https://example.org'), 403);
  assert.equal(check('a'.repeat(64), undefined, 'example.org'), 403);
});
