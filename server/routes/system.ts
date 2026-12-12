import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import { getKnownHostsPath } from '../knownHosts.ts';
import { getSandboxStatus, startSandboxSftpServer, stopSandboxSftpServer } from '../sandboxSftp.ts';
import { getLocalSessionInfo } from '../sessionManager.ts';
import { getSshConfigPath, listAvailableSshKeys } from '../sshConfigParser.ts';
import type { SystemInfo } from '../../src/shared/types.ts';
import { getErrorMessage } from './helpers.ts';

function safeOsUsername(): string {
  try {
    return os.userInfo().username || process.env.USER || 'user';
  } catch {
    return process.env.USER || process.env.LOGNAME || 'user';
  }
}

export function registerSystemRoutes(app: express.Express): void {
  app.get(['/healthz', '/api/health'], (_req, res) => {
    res.status(200).json({ ok: true });
  });

  // System information & quick local locations
  app.get('/api/system', (_req, res) => {
    const home = getLocalSessionInfo().homeDir;
    const candidates = [
      { key: 'home', label: 'Home', path: home },
      { key: 'desktop', label: 'Desktop', path: path.join(home, 'Desktop') },
      { key: 'documents', label: 'Documents', path: path.join(home, 'Documents') },
      { key: 'downloads', label: 'Downloads', path: path.join(home, 'Downloads') },
      { key: 'tmp', label: 'Temp (/tmp)', path: os.tmpdir() },
      { key: 'root', label: 'Root (/)', path: '/' },
    ];
    const quickPaths = candidates.filter((c) => fs.existsSync(c.path));

    const info: SystemInfo = {
      platform: process.platform,
      homedir: home,
      username: safeOsUsername(),
      sshAgentAvailable: Boolean(process.env.SSH_AUTH_SOCK),
      sshConfigPath: getSshConfigPath(),
      knownHostsPath: getKnownHostsPath(),
      sshKeys: listAvailableSshKeys(),
      quickPaths,
    };
    res.json(info);
  });

  // Embedded local SFTP test server controls
  app.get('/api/sandbox/status', (_req, res) => {
    res.json(getSandboxStatus());
  });

  app.post('/api/sandbox/start', async (_req, res) => {
    try {
      const status = await startSandboxSftpServer();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sandbox/stop', async (_req, res) => {
    try {
      await stopSandboxSftpServer();
      res.json(getSandboxStatus());
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });
}
