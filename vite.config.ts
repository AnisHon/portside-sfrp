import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'katex-woff2-only',
        apply: 'build',
        generateBundle(_options, bundle) {
          // Modern browsers & Electron Chromium support woff2 natively; drop legacy KaTeX woff/ttf duplicates (~780 KB saved)
          for (const [fileName, output] of Object.entries(bundle)) {
            if (fileName.endsWith('.css') && output.type === 'asset' && typeof output.source === 'string') {
              output.source = output.source.replace(
                /,url\([^)]*KaTeX_[^)]*\.woff\)\s*format\(["']woff["']\),url\([^)]*KaTeX_[^)]*\.ttf\)\s*format\(["']truetype["']\)/g,
                ''
              );
            }
          }
          for (const fileName of Object.keys(bundle)) {
            if (/KaTeX_.*\.(woff|ttf)$/i.test(fileName)) {
              delete bundle[fileName];
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      sourcemap: false,
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
