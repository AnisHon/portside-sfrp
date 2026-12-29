import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('vault refuses bad configuration and restores a valid backup', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portside-vault-'));
  const before = { ...process.env };
  t.after(async () => {
    for (const key of ['HOME', 'USERPROFILE', 'PORTSIDE_VAULT_KEY']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  process.env.HOME = process.env.USERPROFILE = root;
  delete process.env.PORTSIDE_VAULT_KEY;
  assert.equal(os.homedir(), root);
  const vault = await import('../server/vault.ts');
  const dir = path.join(root, '.config', 'portside-sftp');
  const file = path.join(dir, 'connections.json');
  const conn = { name: 'demo', host: 'localhost', port: 22, username: 'test' };
  assert.deepEqual(vault.listSavedConnections(), []);
  await fs.mkdir(dir, { recursive: true });
  for (const invalid of ['{', '{}', '[{}]']) {
    await fs.writeFile(file, invalid);
    assert.throws(() => vault.saveConnection(conn));
    assert.equal(await fs.readFile(file, 'utf8'), invalid);
  }
  await fs.unlink(file);
  await fs.mkdir(file);
  assert.throws(vault.listSavedConnections);
  await fs.rmdir(file);
  const key = path.join(dir, '.vault.key');
  await fs.writeFile(key, 'broken');
  assert.throws(() => vault.saveConnection({ ...conn, password: 'test' }));
  assert.equal(await fs.readFile(key, 'utf8'), 'broken');
  await fs.unlink(key);
  const first = vault.saveConnection({ ...conn, password: 'test' });
  vault.saveConnection({ ...conn, name: 'second' });
  await fs.writeFile(file, 'broken');
  assert.deepEqual(vault.listSavedConnections(), [first]);
  const quarantine = (await fs.readdir(dir)).find(n => n.startsWith('connections.json.corrupt-'));
  assert.equal(await fs.readFile(path.join(dir, quarantine), 'utf8'), 'broken');
  await fs.unlink(file);
  assert.deepEqual(vault.listSavedConnections(), [first]);
  assert.equal(vault.getSavedConnectionSecrets(first.id).password, 'test');
  assert.ok(!(await fs.readdir(dir)).some(n => n.endsWith('.tmp')));
});
