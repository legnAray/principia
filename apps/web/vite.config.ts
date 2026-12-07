import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER_PORT = process.env.PRINCIPIA_PORT || '4177';
const SERVER_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;

const PDFJS_ASSET_DIRS = ['wasm', 'iccs', 'cmaps', 'standard_fonts'] as const;

const PDFJS_MIME_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
};

function resolvePdfjsDistDir(): string {
  const require = createRequire(import.meta.url);
  return path.dirname(require.resolve('pdfjs-dist/package.json'));
}

function pdfjsAssetsPlugin(): Plugin {
  const pdfjsDir = resolvePdfjsDistDir();
  let resolvedOutDir = path.resolve(process.cwd(), 'dist');

  return {
    name: 'principia-pdfjs-assets',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0];
        if (!rawUrl || !rawUrl.startsWith('/pdfjs/')) {
          next();
          return;
        }

        const rel = rawUrl.slice('/pdfjs/'.length);
        const slashIdx = rel.indexOf('/');
        if (slashIdx <= 0) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        const folder = rel.slice(0, slashIdx);
        const fileRel = rel.slice(slashIdx + 1);
        if (!PDFJS_ASSET_DIRS.includes(folder as (typeof PDFJS_ASSET_DIRS)[number]) || !fileRel) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        let decodedFileRel: string;
        try {
          decodedFileRel = decodeURIComponent(fileRel);
        } catch {
          res.statusCode = 400;
          res.end('Bad request');
          return;
        }

        const baseDir = path.resolve(pdfjsDir, folder);
        const targetPath = path.resolve(baseDir, decodedFileRel);
        if (!targetPath.startsWith(baseDir + path.sep)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        try {
          const stat = fs.statSync(targetPath);
          if (!stat.isFile()) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          const ext = path.extname(targetPath).toLowerCase();
          res.statusCode = 200;
          res.setHeader('Content-Type', PDFJS_MIME_TYPES[ext] ?? 'application/octet-stream');
          res.setHeader('Cache-Control', 'public, max-age=3600');
          fs.createReadStream(targetPath).pipe(res);
        } catch {
          res.statusCode = 404;
          res.end('Not found');
        }
      });
    },
    closeBundle() {
      const targetBase = path.join(resolvedOutDir, 'pdfjs');
      for (const folder of PDFJS_ASSET_DIRS) {
        const srcDir = path.join(pdfjsDir, folder);
        if (!fs.existsSync(srcDir)) continue;
        const destDir = path.join(targetBase, folder);
        fs.mkdirSync(destDir, { recursive: true });
        fs.cpSync(srcDir, destDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssetsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5177,
    proxy: {
      '/api': {
        target: SERVER_ORIGIN,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  optimizeDeps: {
    include: ['pdfjs-dist'],
  },
});
