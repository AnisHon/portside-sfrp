import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalLauncher } from '../server/terminalLauncher.ts';

const local = { target: { type: 'local' }, targetPath: '/tmp' };

function launcher({ platform = 'linux', env = {}, config = {}, installed = [], realpath = () => null }) {
  return createTerminalLauncher({
    platform,
    env: { PATH: '/bin', XDG_CONFIG_HOME: '/config', ...env },
    readText: (filename) => config[filename] ?? '',
    isExecutable: (filename) => installed.includes(filename),
    realpath,
  });
}

test('KDE preference beats generic XDG list and preset order, explicit app choice wins', () => {
  const app = launcher({
    env: { XDG_CURRENT_DESKTOP: 'KDE' },
    config: {
      '/config/kdeglobals': '[General]\nTerminalApplication=/bin/ghostty\n',
      '/config/xdg-terminals.list': 'kitty.desktop',
    },
    installed: ['/bin/konsole', '/bin/kitty', '/bin/ghostty'],
  });
  assert.equal(app.detectTerminals().systemDefaultId, 'ghostty');
  assert.equal(app.buildLaunchSpec(local).executable, '/bin/ghostty');
  assert.equal(app.buildLaunchSpec(local, { preferredTerminalId: 'konsole' }).executable, '/bin/konsole');
});

test('desktop XDG list skips unavailable entries and recognizes desktop actions', () => {
  const app = launcher({
    env: { XDG_CURRENT_DESKTOP: 'GNOME' },
    config: {
      '/config/gnome-xdg-terminals.list': '# ignored\nmissing.desktop\ncom.mitchellh.ghostty.desktop:new-window',
      '/config/xdg-terminals.list': 'kitty.desktop',
    },
    installed: ['/bin/kitty', '/bin/ghostty'],
  });
  assert.equal(app.buildLaunchSpec(local).executable, '/bin/ghostty');
});

test('system alternatives and TERMINAL override preset priorities', () => {
  const options = {
    installed: ['/bin/kitty', '/bin/konsole', '/bin/x-terminal-emulator'],
    realpath: () => '/bin/konsole',
  };
  assert.equal(launcher(options).detectTerminals().autoTerminalId, 'konsole');
  assert.equal(launcher({ ...options, env: { TERMINAL: 'kitty' } }).detectTerminals().autoTerminalId, 'kitty');
});

test('macOS SSH handler selects iTerm, unknown handler is visibly a fallback', () => {
  const options = {
    platform: 'darwin',
    installed: ['/System/Applications/Utilities/Terminal.app', '/Applications/iTerm.app'],
  };
  const app = launcher({ ...options, env: { PORTSIDE_MACOS_SSH_APP: '/Applications/iTerm.app' } });
  assert.equal(app.buildLaunchSpec(local).profile.id, 'iterm2');
  const fallback = launcher({ ...options, env: { PORTSIDE_MACOS_SSH_APP: '/Applications/Other.app' } });
  assert.equal(fallback.detectTerminals().systemDefaultId, null);
  assert.equal(fallback.detectTerminals().autoTerminalId, 'macos-terminal');
  assert.equal(fallback.buildLaunchSpec(local).usedFallback, true);
});

test('KDE service takes priority over the XDG helper, without guessing from KDE alone', () => {
  const options = {
    env: { XDG_CURRENT_DESKTOP: 'KDE' },
    installed: ['/bin/konsole', '/bin/kitty', '/bin/xdg-terminal-exec'],
  };
  const app = launcher({
    ...options,
    config: { '/config/kdeglobals': '[General]\nTerminalService=kitty.desktop' },
  });
  assert.equal(app.detectTerminals().systemDefaultId, 'kitty');
  assert.equal(launcher(options).buildLaunchSpec(local).executable, '/bin/xdg-terminal-exec');
});
