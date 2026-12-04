import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp minimal geometric "P" scholarly icon PNG in memory without native deps.
 */
function generateIconPng(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = Math.floor(size * 0.18);

  const insideRoundedRect = (x: number, y: number): boolean => {
    const cx = x < radius ? radius : x >= size - radius ? size - radius - 1 : x;
    const cy = y < radius ? radius : y >= size - radius ? size - radius - 1 : y;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };

  const isLetterP = (x: number, y: number): boolean => {
    const nx = x / size;
    const ny = y / size;
    // Vertical stem
    if (nx >= 0.3 && nx <= 0.43 && ny >= 0.22 && ny <= 0.78) return true;
    // Top bar
    if (nx >= 0.3 && nx <= 0.65 && ny >= 0.22 && ny <= 0.34) return true;
    // Mid bar
    if (nx >= 0.3 && nx <= 0.65 && ny >= 0.48 && ny <= 0.59) return true;
    // Right curve of bowl
    if (nx >= 0.56 && nx <= 0.7 && ny >= 0.26 && ny <= 0.55) return true;
    return false;
  };

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter byte
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      if (!insideRoundedRect(x, y)) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
      } else if (isLetterP(x, y)) {
        // Crisp off-white P
        raw[idx] = 250;
        raw[idx + 1] = 250;
        raw[idx + 2] = 249;
        raw[idx + 3] = 255;
      } else {
        // Deep slate ink background (#18181b)
        raw[idx] = 24;
        raw[idx + 1] = 24;
        raw[idx + 2] = 27;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function build(): Promise<void> {
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(path.join(distDir, 'icons'), { recursive: true });

  await esbuild.build({
    entryPoints: [
      path.join(rootDir, 'src/popup.ts'),
      path.join(rootDir, 'src/options.ts'),
    ],
    outdir: distDir,
    bundle: true,
    format: 'esm',
    target: 'chrome120',
    sourcemap: false,
  });

  await fs.copyFile(path.join(rootDir, 'manifest.json'), path.join(distDir, 'manifest.json'));
  await fs.copyFile(path.join(rootDir, 'src/popup.html'), path.join(distDir, 'popup.html'));
  await fs.copyFile(path.join(rootDir, 'src/options.html'), path.join(distDir, 'options.html'));

  for (const size of [16, 48, 128]) {
    await fs.writeFile(path.join(distDir, 'icons', `icon${size}.png`), generateIconPng(size));
  }

  console.log(`[extension] Built unpacked MV3 extension to ${distDir}`);
}

build().catch((err) => {
  console.error('[extension] Build failed:', err);
  process.exit(1);
});
