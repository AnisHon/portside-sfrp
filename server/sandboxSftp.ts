import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import type { SandboxStatus } from '../src/shared/types.ts';
import { computeSha256Fingerprint } from './knownHosts.ts';

const { Server: SshServer, utils: sshUtils } = ssh2;
const SFTP_STATUS_CODE = sshUtils.sftp.STATUS_CODE;
const SFTP_OPEN_MODE = sshUtils.sftp.OPEN_MODE;

const SANDBOX_ROOT = path.join(os.tmpdir(), 'portside-sftp-sandbox');
export const SANDBOX_PROFILE_ID = 'sandbox-local-sftp';

interface SandboxState {
  server: ssh2.Server | null;
  clients: Set<ssh2.Connection>;
  port: number;
  username: string;
  password: string;
  fingerprint: string;
  running: boolean;
}

const state: SandboxState = {
  server: null,
  clients: new Set(),
  port: 0,
  username: 'deploy',
  password: '',
  fingerprint: '',
  running: false,
};

function seedSandboxFiles(): void {
  fs.mkdirSync(SANDBOX_ROOT, { recursive: true });
  const marker = path.join(SANDBOX_ROOT, '.portside-seeded-v2');
  if (fs.existsSync(marker)) return;

  const dirs = [
    'app',
    'app/src',
    'app/src/components',
    'app/config',
    'docs',
    'logs',
    'backups',
    'media',
    '.config',
    '.ssh',
  ];
  for (const d of dirs) {
    fs.mkdirSync(path.join(SANDBOX_ROOT, d), { recursive: true });
  }

  const files: { rel: string; content: string; mode?: number }[] = [
    {
      rel: 'README.md',
      content: `# Portside SFTP 测试节点

本目录由内置的真实 **SSH2/SFTP 服务端**（监听 \`127.0.0.1\`）提供，支持 Markdown 渲染、**Mermaid 架构图**、**KaTeX 数学公式**与代码语法高亮。

## 数据流架构（Mermaid）

\`\`\`mermaid
flowchart LR
  A[Finder / Dolphin 拖拽] --> B[Portside 前端界面]
  B --> C[Express 流式代理]
  C -->|SSH2 SFTP v3| D[远程 Linux / macOS 节点]
  D -->|SHA-256 指纹校验| E[known_hosts]
\`\`\`

## 吞吐与传输时间估算（KaTeX）

给定文件大小 $S$（字节）与实测吞吐速率 $R$（字节/秒），剩余传输时间 $\\text{ETA}$ 满足：

$$
\\text{ETA} = \\left\\lceil \\frac{S - B_{\\text{done}}}{R} \\right\\rceil, \\qquad R_t = 0.6 R_{t-1} + 0.4 \\frac{\\Delta B}{\\Delta t}
$$

## 快速检查表

| 文件路径 | 默认推荐打开方式 | 说明 |
| --- | --- | --- |
| \`README.md\` | Markdown 渲染 | 含 Mermaid 与 KaTeX |
| \`app/src/server.ts\` | 代码高亮查看器 | TypeScript 源码（非视频） |
| \`deploy.sh\` | 代码高亮 / 编辑 | Bash 部署脚本（\`0755\`） |
| \`media/architecture.svg\` | 图像查看 / 代码 | 矢量架构图 |

## 示例代码块

\`\`\`typescript
export async function syncArtifact(host: string, remotePath: string): Promise<number> {
  const started = performance.now();
  console.log(\`Uploading to \${host}:\${remotePath}\`);
  return Math.round(performance.now() - started);
}
\`\`\`
`,
    },
    {
      rel: 'docs/architecture.md',
      content: `# SFTP 传输与主机校验流程

\`\`\`mermaid
sequenceDiagram
  participant UI as Portside UI
  participant API as Local SFTP Engine
  participant SSH as Remote sshd
  UI->>API: POST /api/sessions/connect
  API->>SSH: SSH2 Handshake
  SSH-->>API: Host Public Key (SHA-256)
  API-->>UI: HostKeyChallenge (unknown / mismatch)
  UI->>API: Trust & Save to known_hosts
  API->>SSH: SFTP Subsystem Ready
\`\`\`

当窗口大小 $W = 64\\,\\text{KB}$ 且链路往返延迟为 $\\text{RTT}$ 时，单流理论带宽上限为：

$$
B_{\\max} = \\frac{W}{\\text{RTT}}
$$
`,
    },
    {
      rel: '.env.production',
      content: `NODE_ENV=production\nPORT=8080\nLOG_LEVEL=info\nWORKERS=4\nREGION=ap-northeast-1\n`,
      mode: 0o600,
    },
    {
      rel: '.bashrc',
      content: `# ~/.bashrc\nexport EDITOR=vim\nexport HISTSIZE=5000\nalias ll='ls -alF'\n`,
      mode: 0o644,
    },
    {
      rel: 'deploy.sh',
      content: `#!/usr/bin/env bash\nset -euo pipefail\n\necho "[deploy] Pulling latest build artifacts..."\nsystemctl reload portside-api.service\necho "[deploy] Health check passed."\n`,
      mode: 0o755,
    },
    {
      rel: 'app/package.json',
      content: JSON.stringify(
        {
          name: 'edge-gateway',
          version: '2.4.1',
          type: 'module',
          scripts: {
            start: 'node dist/server.js',
            health: 'curl -sf http://127.0.0.1:8080/healthz',
          },
        },
        null,
        2
      ),
    },
    {
      rel: 'app/src/server.ts',
      content: `import http from 'node:http';\n\nconst port = Number(process.env.PORT ?? 8080);\n\nconst server = http.createServer((req, res) => {\n  if (req.url === '/healthz') {\n    res.writeHead(200, { 'Content-Type': 'application/json' });\n    res.end(JSON.stringify({ ok: true, uptime: process.uptime() }));\n    return;\n  }\n  res.writeHead(200, { 'Content-Type': 'text/plain' });\n  res.end('Edge Gateway Online\\n');\n});\n\nserver.listen(port, () => {\n  console.log(\`Listening on :\${port}\`);\n});\n`,
    },
    {
      rel: 'app/src/components/MetricsCard.tsx',
      content: `export function MetricsCard({ label, value }: { label: string; value: string }) {\n  return (\n    <section className="border border-slate-200 rounded-md p-4">\n      <div className="text-xs text-slate-500">{label}</div>\n      <div className="text-xl font-mono tabular-nums mt-1">{value}</div>\n    </section>\n  );\n}\n`,
    },
    {
      rel: 'app/config/nginx.conf',
      content: `upstream edge_backend {\n    server 127.0.0.1:8080 keepalive 32;\n}\n\nserver {\n    listen 443 ssl http2;\n    server_name api.example.internal;\n\n    location / {\n        proxy_pass http://edge_backend;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n    }\n}\n`,
    },
    {
      rel: 'logs/access.log',
      content: [
        '2026-11-28T08:11:02Z GET /healthz 200 1.2ms',
        '2026-11-28T08:11:18Z POST /v1/events 202 8.4ms',
        '2026-11-28T08:12:04Z GET /v1/releases/latest 200 4.1ms',
        '2026-11-28T08:12:30Z GET /healthz 200 0.9ms',
        '2026-11-28T08:13:12Z PUT /v1/artifacts/manifest.json 200 14.6ms',
      ].join('\n') + '\n',
    },
    {
      rel: 'logs/worker.log',
      content: `[INFO] Queue worker started (concurrency=8)\n[INFO] Connected to upstream stream\n[INFO] Processed batch #1042 (128 items in 420ms)\n`,
    },
    {
      rel: 'media/architecture.svg',
      content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320" width="640" height="320">
  <rect width="640" height="320" fill="#0F172A" rx="12"/>
  <rect x="44" y="106" width="144" height="108" rx="8" fill="#1E293B" stroke="#3B82F6" stroke-width="2"/>
  <text x="116" y="155" fill="#F8FAFC" font-family="sans-serif" font-size="15" font-weight="600" text-anchor="middle">Portside UI</text>
  <text x="116" y="178" fill="#94A3B8" font-family="monospace" font-size="11" text-anchor="middle">Finder / Dolphin</text>
  <rect x="248" y="106" width="144" height="108" rx="8" fill="#1E293B" stroke="#64748B" stroke-width="1.5"/>
  <text x="320" y="155" fill="#F8FAFC" font-family="sans-serif" font-size="15" font-weight="600" text-anchor="middle">SSH2 Engine</text>
  <text x="320" y="178" fill="#94A3B8" font-family="monospace" font-size="11" text-anchor="middle">SFTP v3 Streams</text>
  <rect x="452" y="106" width="144" height="108" rx="8" fill="#1E293B" stroke="#10B981" stroke-width="2"/>
  <text x="524" y="155" fill="#F8FAFC" font-family="sans-serif" font-size="15" font-weight="600" text-anchor="middle">Remote Host</text>
  <text x="524" y="178" fill="#94A3B8" font-family="monospace" font-size="11" text-anchor="middle">Linux / macOS</text>
  <line x1="188" y1="160" x2="248" y2="160" stroke="#3B82F6" stroke-width="2"/>
  <line x1="392" y1="160" x2="452" y2="160" stroke="#10B981" stroke-width="2"/>
</svg>`,
    },
    {
      rel: 'backups/release-notes.txt',
      content: `Release v2.4.1\n- Improved SFTP stream backpressure handling\n- Added SHA-256 checksum verification\n- Fixed symlink target resolution\n`,
    },
    {
      rel: '.config/app-settings.json',
      content: JSON.stringify({ theme: 'system', maxConcurrentTransfers: 4, followSymlinks: true }, null, 2),
    },
  ];

  for (const f of files) {
    const dest = path.join(SANDBOX_ROOT, f.rel);
    fs.writeFileSync(dest, f.content, 'utf8');
    if (f.mode) {
      try {
        fs.chmodSync(dest, f.mode);
      } catch {
        // Ignore
      }
    }
  }
  fs.writeFileSync(marker, new Date().toISOString());
}

/**
 * Strictly confine virtual SFTP POSIX paths inside SANDBOX_ROOT.
 */
function resolveSandboxPath(virtualPath: string): string {
  const normalized = path.posix.normalize('/' + (virtualPath || '/'));
  const relative = normalized.replace(/^\/+/, '');
  const resolved = path.resolve(SANDBOX_ROOT, relative);
  if (resolved !== SANDBOX_ROOT && !resolved.startsWith(SANDBOX_ROOT + path.sep)) {
    throw new Error('Path traversal outside sandbox root rejected');
  }
  return resolved;
}

function toAttrs(st: fs.Stats): ssh2.Attributes {
  return {
    mode: st.mode,
    uid: st.uid,
    gid: st.gid,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000),
  };
}

function formatLongname(name: string, st: fs.Stats): string {
  const isDir = st.isDirectory();
  const isLink = st.isSymbolicLink();
  const prefix = isDir ? 'd' : isLink ? 'l' : '-';
  const m = st.mode & 0o777;
  const bits = [
    m & 0o400 ? 'r' : '-',
    m & 0o200 ? 'w' : '-',
    m & 0o100 ? 'x' : '-',
    m & 0o040 ? 'r' : '-',
    m & 0o020 ? 'w' : '-',
    m & 0o010 ? 'x' : '-',
    m & 0o004 ? 'r' : '-',
    m & 0o002 ? 'w' : '-',
    m & 0o001 ? 'x' : '-',
  ].join('');
  return `${prefix}${bits} 1 deploy deploy ${st.size} Nov 28 08:00 ${name}`;
}

function attachSftpHandler(sftp: ssh2.SFTPWrapper): void {
  const openFiles = new Map<number, { fd: number; path: string }>();
  const openDirs = new Map<number, { path: string; entries: string[]; read: boolean }>();
  let nextHandleId = 1;

  const allocHandle = (): Buffer => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(nextHandleId++, 0);
    return buf;
  };

  const readHandleId = (buf: Buffer): number => (buf.length >= 4 ? buf.readUInt32BE(0) : -1);

  sftp.on('REALPATH', (reqid, p) => {
    try {
      const normalized = path.posix.normalize('/' + (p && p !== '.' ? p : '/'));
      const real = resolveSandboxPath(normalized);
      const st = fs.statSync(real);
      sftp.name(reqid, [{ filename: normalized, longname: formatLongname(normalized, st), attrs: toAttrs(st) }]);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.NO_SUCH_FILE);
    }
  });

  sftp.on('STAT', (reqid, p) => {
    try {
      const st = fs.statSync(resolveSandboxPath(p));
      sftp.attrs(reqid, toAttrs(st));
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.NO_SUCH_FILE);
    }
  });

  sftp.on('LSTAT', (reqid, p) => {
    try {
      const st = fs.lstatSync(resolveSandboxPath(p));
      sftp.attrs(reqid, toAttrs(st));
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.NO_SUCH_FILE);
    }
  });

  sftp.on('FSTAT', (reqid, handle) => {
    const rec = openFiles.get(readHandleId(handle));
    if (!rec) return sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    try {
      sftp.attrs(reqid, toAttrs(fs.fstatSync(rec.fd)));
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('OPENDIR', (reqid, p) => {
    try {
      const real = resolveSandboxPath(p);
      const entries = fs.readdirSync(real);
      const h = allocHandle();
      openDirs.set(readHandleId(h), { path: real, entries, read: false });
      sftp.handle(reqid, h);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.NO_SUCH_FILE);
    }
  });

  sftp.on('READDIR', (reqid, handle) => {
    const rec = openDirs.get(readHandleId(handle));
    if (!rec) return sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    if (rec.read) return sftp.status(reqid, SFTP_STATUS_CODE.EOF);
    rec.read = true;
    const list: ssh2.FileEntry[] = [];
    for (const name of rec.entries) {
      if (name.startsWith('.portside-seeded')) continue;
      try {
        const st = fs.lstatSync(path.join(rec.path, name));
        list.push({ filename: name, longname: formatLongname(name, st), attrs: toAttrs(st) });
      } catch {
        // Skip disappearing entries
      }
    }
    if (list.length === 0) {
      return sftp.status(reqid, SFTP_STATUS_CODE.EOF);
    }
    sftp.name(reqid, list);
  });

  sftp.on('OPEN', (reqid, p, flags, attrs) => {
    try {
      const real = resolveSandboxPath(p);
      let fsFlags = 0;
      const canRead = Boolean(flags & SFTP_OPEN_MODE.READ);
      const canWrite = Boolean(flags & SFTP_OPEN_MODE.WRITE);
      if (canRead && canWrite) fsFlags |= fs.constants.O_RDWR;
      else if (canWrite) fsFlags |= fs.constants.O_WRONLY;
      else fsFlags |= fs.constants.O_RDONLY;

      if (flags & SFTP_OPEN_MODE.CREAT) fsFlags |= fs.constants.O_CREAT;
      if (flags & SFTP_OPEN_MODE.TRUNC) fsFlags |= fs.constants.O_TRUNC;
      if (flags & SFTP_OPEN_MODE.APPEND) fsFlags |= fs.constants.O_APPEND;
      if (flags & SFTP_OPEN_MODE.EXCL) fsFlags |= fs.constants.O_EXCL;

      const mode = attrs?.mode ? attrs.mode & 0o777 : 0o644;
      const fd = fs.openSync(real, fsFlags, mode);
      const h = allocHandle();
      openFiles.set(readHandleId(h), { fd, path: real });
      sftp.handle(reqid, h);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('READ', (reqid, handle, offset, length) => {
    const rec = openFiles.get(readHandleId(handle));
    if (!rec) return sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    try {
      const size = Math.min(length, 65536);
      const buf = Buffer.alloc(size);
      const bytesRead = fs.readSync(rec.fd, buf, 0, size, offset);
      if (bytesRead === 0) {
        sftp.status(reqid, SFTP_STATUS_CODE.EOF);
      } else {
        sftp.data(reqid, buf.subarray(0, bytesRead));
      }
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('WRITE', (reqid, handle, offset, data) => {
    const rec = openFiles.get(readHandleId(handle));
    if (!rec) return sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    try {
      fs.writeSync(rec.fd, data, 0, data.length, offset);
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('CLOSE', (reqid, handle) => {
    const id = readHandleId(handle);
    const f = openFiles.get(id);
    if (f) {
      try {
        fs.closeSync(f.fd);
      } catch {
        // Ignore
      }
      openFiles.delete(id);
      return sftp.status(reqid, SFTP_STATUS_CODE.OK);
    }
    if (openDirs.has(id)) {
      openDirs.delete(id);
      return sftp.status(reqid, SFTP_STATUS_CODE.OK);
    }
    sftp.status(reqid, SFTP_STATUS_CODE.OK);
  });

  sftp.on('MKDIR', (reqid, p, attrs) => {
    try {
      const real = resolveSandboxPath(p);
      fs.mkdirSync(real, { mode: attrs?.mode ? attrs.mode & 0o777 : 0o755 });
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('RMDIR', (reqid, p) => {
    try {
      const real = resolveSandboxPath(p);
      if (real === SANDBOX_ROOT) return sftp.status(reqid, SFTP_STATUS_CODE.PERMISSION_DENIED);
      fs.rmdirSync(real);
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('REMOVE', (reqid, p) => {
    try {
      const real = resolveSandboxPath(p);
      if (real === SANDBOX_ROOT) return sftp.status(reqid, SFTP_STATUS_CODE.PERMISSION_DENIED);
      fs.unlinkSync(real);
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('RENAME', (reqid, oldPath, newPath) => {
    try {
      const from = resolveSandboxPath(oldPath);
      const to = resolveSandboxPath(newPath);
      if (from === SANDBOX_ROOT) return sftp.status(reqid, SFTP_STATUS_CODE.PERMISSION_DENIED);
      fs.renameSync(from, to);
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('SETSTAT', (reqid, p, attrs) => {
    try {
      const real = resolveSandboxPath(p);
      if (typeof attrs.mode === 'number') {
        fs.chmodSync(real, attrs.mode & 0o7777);
      }
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('FSETSTAT', (reqid, handle, attrs) => {
    const rec = openFiles.get(readHandleId(handle));
    if (!rec) return sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    try {
      if (typeof attrs.mode === 'number') {
        fs.fchmodSync(rec.fd, attrs.mode & 0o7777);
      }
      sftp.status(reqid, SFTP_STATUS_CODE.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('READLINK', (reqid, p) => {
    try {
      const real = resolveSandboxPath(p);
      const target = fs.readlinkSync(real);
      sftp.name(reqid, [{ filename: target, longname: target, attrs: {} as ssh2.Attributes }]);
    } catch {
      sftp.status(reqid, SFTP_STATUS_CODE.FAILURE);
    }
  });

  sftp.on('end', () => {
    for (const f of openFiles.values()) {
      try {
        fs.closeSync(f.fd);
      } catch {
        // Ignore
      }
    }
    openFiles.clear();
    openDirs.clear();
  });
}

export async function startSandboxSftpServer(): Promise<SandboxStatus> {
  if (state.running && state.server) {
    return getSandboxStatus();
  }

  seedSandboxFiles();

  // Generate an ephemeral RSA host key in memory for the loopback test server
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const parsedKey = sshUtils.parseKey(privateKey);
  const pubKeyBuf = !Array.isArray(parsedKey) && !(parsedKey instanceof Error)
    ? parsedKey.getPublicSSH()
    : Buffer.alloc(0);

  const ephemeralPassword = crypto.randomBytes(9).toString('base64url');
  state.password = ephemeralPassword;
  state.fingerprint = pubKeyBuf.length > 0 ? computeSha256Fingerprint(pubKeyBuf) : 'SHA256:ephemeral';

  const srv = new SshServer({ hostKeys: [privateKey] }, (client) => {
    state.clients.add(client);
    client.once('close', () => {
      state.clients.delete(client);
    });

    client.on('authentication', (ctx) => {
      if (
        ctx.method === 'password' &&
        ctx.username === state.username &&
        ctx.password.length === state.password.length &&
        crypto.timingSafeEqual(Buffer.from(ctx.password), Buffer.from(state.password))
      ) {
        return ctx.accept();
      }
      ctx.reject(['password']);
    });

    client.on('ready', () => {
      client.on('request', (accept, reject, name) => {
        if ((name as string) === 'keepalive@openssh.com') {
          accept?.();
        } else {
          reject?.();
        }
      });

      client.on('session', (accept) => {
        const session = accept();
        session.on('error', () => {
          // Ignore abrupt session disconnects
        });
        session.on('sftp', (acceptSftp) => {
          const sftpStream = acceptSftp();
          sftpStream.on('error', () => {
            // Ignore abrupt SFTP stream disconnects
          });
          attachSftpHandler(sftpStream);
        });
      });
    });

    client.on('error', () => {
      // Ignore client disconnects
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onInitialError = (err: Error) => reject(err);
    srv.once('error', onInitialError);
    srv.listen(0, '127.0.0.1', () => {
      srv.off('error', onInitialError);
      srv.on('error', () => {
        // Ignore post-startup server socket errors
      });
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        state.port = addr.port;
      }
      state.server = srv;
      state.running = true;
      resolve();
    });
  });

  return getSandboxStatus();
}

export async function stopSandboxSftpServer(): Promise<void> {
  if (!state.server) return;
  const srv = state.server;
  state.server = null;
  state.running = false;
  state.port = 0;
  for (const client of state.clients) {
    try {
      client.end();
    } catch {
      // Ignore
    }
  }
  state.clients.clear();
  await new Promise<void>((resolve) => srv.close(() => resolve()));
}

export function getSandboxInternalPassword(): string {
  return state.password;
}

export function getSandboxStatus(): SandboxStatus {
  return {
    running: state.running,
    host: '127.0.0.1',
    port: state.port,
    username: state.username,
    fingerprint: state.fingerprint,
    rootDir: SANDBOX_ROOT,
    profileId: SANDBOX_PROFILE_ID,
  };
}
