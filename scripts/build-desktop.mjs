import * as esbuild from 'esbuild';

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
};

async function buildDesktop() {
  await Promise.all([
    esbuild.build({
      ...commonOptions,
      entryPoints: ['server/officeWorker.cjs'],
      outfile: 'dist-electron/officeWorker.cjs',
    }),
    esbuild.build({
      ...commonOptions,
      entryPoints: ['server.ts'],
      outfile: 'dist-electron/server.cjs',
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      // Keep native/optional SSH2 addons external so Electron loads platform-rebuilt .node binaries
      // from app.asar.unpacked. Vite is dev-only and dead-code-eliminated in production.
      external: ['ssh2', 'cpu-features', 'vite'],
    }),
    esbuild.build({
      ...commonOptions,
      entryPoints: ['electron/main.ts'],
      outfile: 'dist-electron/main.cjs',
      external: ['electron'],
    }),
    esbuild.build({
      ...commonOptions,
      entryPoints: ['electron/preload.ts'],
      outfile: 'dist-electron/preload.cjs',
      external: ['electron'],
    }),
  ]);
}

buildDesktop().catch((err) => {
  console.error('Desktop build failed:', err);
  process.exit(1);
});
