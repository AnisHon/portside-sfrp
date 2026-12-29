import 'dotenv/config';
import { registerTools } from './server/routes/tools.ts';
import { desktopSession } from './server/desktopSession.ts';
import { unlockDesktopVault } from './server/vault.ts';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { getErrorMessage } from './server/routes/helpers.ts';
import { registerSystemRoutes } from './server/routes/system.ts';
import { registerConnectionRoutes } from './server/routes/connections.ts';
import { registerTerminalRoutes } from './server/routes/terminal.ts';
import { registerSessionRoutes } from './server/routes/sessions.ts';
import { registerSafetyRoutes } from './server/routes/safety.ts';
import { registerFileReadRoutes } from './server/routes/fileReads.ts';
import { registerDownloadRoutes } from './server/routes/downloads.ts';
import { registerFileWriteRoutes } from './server/routes/fileWrites.ts';
import { registerSearchRoutes } from './server/routes/search.ts';
import { registerTransferRoutes } from './server/routes/transfers.ts';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

async function bootstrap() {
  const app = express();
  if (process.env.PORTSIDE_EMBEDDED === '1') {
    const init = await new Promise<{ token: string; key?: string }>(resolve => process.once('message', resolve));
    if (!/^[a-f0-9]{64}$/.test(init.token)) throw new Error('Invalid desktop session');
    if (init.key) unlockDesktopVault(init.key);
    app.use(desktopSession(init.token));
  }
  app.use(express.json({ limit: '10mb' }));

  registerTools(app);
  registerSystemRoutes(app);
  registerConnectionRoutes(app);
  registerTerminalRoutes(app);
  registerSessionRoutes(app);
  registerSafetyRoutes(app);
  registerFileReadRoutes(app);
  registerDownloadRoutes(app);
  registerFileWriteRoutes(app);
  registerSearchRoutes(app);
  registerTransferRoutes(app);

  const httpServer = http.createServer(app);

  // Mount Vite middleware in development, static dist in production (with safe fallback if vite devDependencies are omitted)
  const distDir = process.env.PORTSIDE_DIST_DIR || path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isRunningUnderTsx =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    (!isRunningUnderTsx && hasBuiltDist);

  let mountedStatic = false;
  const mountStaticDist = () => {
    if (mountedStatic) return;
    mountedStatic = true;
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).json({ error: 'Frontend build (dist/index.html) not found' });
      }
    });
  };

  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const hmrDisabled = process.env.DISABLE_HMR === 'true';
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: !hmrDisabled,
          ws: { server: httpServer },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (err) {
      if (hasBuiltDist) {
        console.warn('Vite unavailable; falling back to static dist assets:', getErrorMessage(err));
        mountStaticDist();
      } else {
        throw err;
      }
    }
  } else {
    mountStaticDist();
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, HOST, () => {
      httpServer.off('error', reject);
      const address = httpServer.address();
      const port = address && typeof address !== 'string' ? address.port : PORT;
      console.log(`Portside SFTP server running on http://${HOST}:${port}`);
      if (PORT === 0 && process.send) process.send({ type: 'listening', port });
      resolve();
    });
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Portside SFTP server:', err);
  process.exit(1);
});
