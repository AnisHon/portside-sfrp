import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, mock, test } from 'node:test';
import { defaultPreferences } from '../src/shared/preferences.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'portside-settings-'));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const stub = mock.method(os, 'homedir', () => home);
const { getFileOpenPreferences: read, saveFileOpenPreferences: save } =
  await import('../server/preferences.ts');
stub.mock.restore();

test('defaults are independent copies', () => {
  const prefs = read();
  delete prefs.extensionMap.md;
  assert.deepEqual(read(), defaultPreferences);
});

test('existing profiles retain custom rules and receive new defaults', () => {
  save({ extensionMap: { '.TXT': 'code' }, theme: 'dark', locale: 'en' });
  const prefs = read();
  assert.equal(prefs.theme, 'dark');
  assert.equal(prefs.extensionMap.txt, 'code');
  assert.equal(prefs.askDownloadLocation, true);
  assert.equal(prefs.mediaVolume, defaultPreferences.mediaVolume);
});

test('saving preserves empty rule sets, muted volume, and disabled toggles', () => {
  const saved = save({
    ...defaultPreferences,
    extensionMap: {},
    downloadDirectory: home,
    askDownloadLocation: false,
    startSplit: true,
    foldersFirst: false,
    expandTransfers: false,
    mediaVolume: 0,
    shortcuts: { refresh: 'F6' },
    locale: 'zh-CN',
  });
  assert.deepEqual(read(), saved);
  assert.equal(Object.keys(read().extensionMap).length, 0);
  assert.equal(read().downloadDirectory, home);
  assert.equal(read().mediaVolume, 0);
  assert.equal(read().expandTransfers, false);
});

test('invalid values cannot enable automatic downloads or unexpected locales', () => {
  save({ locale: 'unknown', downloadDirectory: '../invalid', askDownloadLocation: 'false',
    mediaVolume: 2, extensionMap: { md: 'unknown' }, shortcuts: { unknown: 'X' } });
  const prefs = read();
  assert.equal(prefs.locale, undefined);
  assert.equal(prefs.downloadDirectory, '');
  assert.equal(prefs.askDownloadLocation, true);
  assert.equal(prefs.mediaVolume, 1);
  assert.equal(prefs.extensionMap.md, undefined);
  assert.deepEqual(prefs.shortcuts, {});
});
