import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AgentsFileSchema,
  isSafeBareFilename,
  PaperMetaSchema,
  TaxonomySchema,
  type AgentsFile,
  type PaperMeta,
  type Taxonomy,
} from '@principia/shared';
import { DEFAULT_AGENTS_FILE, type ServerConfig } from '../config.js';

const SAFE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function assertSafeId(id: string, label = 'id'): void {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid ${label}: "${id}"`);
  }
}

export async function atomicWriteFile(
  filePath: string,
  content: string | Buffer,
  mode?: number,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, mode !== undefined ? { mode } : undefined);
    if (mode !== undefined) {
      await fs.chmod(tmpPath, mode).catch(() => {});
    }
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function atomicWriteJson(filePath: string, data: unknown, mode?: number): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  await atomicWriteFile(filePath, serialized, mode);
}

export async function computeFileMd5(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fsSync.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function computeBufferMd5(buf: Buffer | string): string {
  return crypto.createHash('md5').update(buf).digest('hex');
}

export async function verifyPdfFile(filePath: string, minBytes = 16): Promise<{ size: number }> {
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) {
    throw new Error('Selected path is not a regular file.');
  }
  if (stat.size < minBytes) {
    throw new Error(`File is too small to be a valid PDF (${stat.size} bytes).`);
  }

  const fh = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await fh.read(header, 0, 5, 0);
    if (bytesRead < 5 || header.toString('ascii') !== '%PDF-') {
      throw new Error('File does not start with a valid %PDF- header.');
    }
  } finally {
    await fh.close();
  }

  return { size: stat.size };
}

export class FsStore {
  constructor(public readonly config: ServerConfig) {}

  async ensureDataLayout(): Promise<void> {
    await fs.mkdir(this.config.dataDir, { recursive: true });
    await fs.mkdir(this.config.localDir, { recursive: true });
    await fs.mkdir(this.config.chatsDir, { recursive: true });
    await fs.mkdir(this.config.metaDir, { recursive: true });
    await fs.mkdir(this.config.papersDir, { recursive: true });

    // Ensure taxonomy.json exists
    try {
      await fs.access(this.config.taxonomyPath);
    } catch {
      const initial: Taxonomy = { schemaVersion: 1, folders: [] };
      await atomicWriteJson(this.config.taxonomyPath, initial);
    }

    // Ensure agents.json exists
    try {
      await fs.access(this.config.agentsPath);
    } catch {
      await atomicWriteJson(this.config.agentsPath, DEFAULT_AGENTS_FILE);
    }
  }

  getPaperDir(paperId: string): string {
    assertSafeId(paperId, 'paperId');
    const resolved = path.resolve(this.config.papersDir, paperId);
    const parent = path.resolve(this.config.papersDir);
    if (!resolved.startsWith(`${parent}${path.sep}`)) {
      throw new Error('Invalid paper directory path');
    }
    return resolved;
  }

  getPaperMetaPath(paperId: string): string {
    return path.join(this.getPaperDir(paperId), '.meta', 'meta.json');
  }

  getPaperPdfPath(meta: Pick<PaperMeta, 'id' | 'pdfFilename'>): string {
    if (!isSafeBareFilename(meta.pdfFilename)) {
      throw new Error(`Unsafe pdfFilename: "${meta.pdfFilename}"`);
    }
    return path.join(this.getPaperDir(meta.id), meta.pdfFilename);
  }

  async readTaxonomy(): Promise<Taxonomy> {
    try {
      const raw = await fs.readFile(this.config.taxonomyPath, 'utf8');
      return TaxonomySchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { schemaVersion: 1, folders: [] };
      }
      throw err;
    }
  }

  async writeTaxonomy(taxonomy: Taxonomy): Promise<void> {
    const validated = TaxonomySchema.parse(taxonomy);
    await atomicWriteJson(this.config.taxonomyPath, validated);
  }

  async readPaperMeta(paperId: string): Promise<PaperMeta | null> {
    try {
      const raw = await fs.readFile(this.getPaperMetaPath(paperId), 'utf8');
      return PaperMetaSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async writePaperMeta(meta: PaperMeta): Promise<void> {
    const validated = PaperMetaSchema.parse(meta);
    await atomicWriteJson(this.getPaperMetaPath(validated.id), validated);
  }

  async listAllPaperMetas(): Promise<PaperMeta[]> {
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(this.config.papersDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }

    const metas: PaperMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!SAFE_ID_RE.test(entry.name)) continue;
      try {
        const meta = await this.readPaperMeta(entry.name);
        if (meta) {
          metas.push(meta);
        }
      } catch (err) {
        console.warn(`[FsStore] Skipping malformed paper meta in "${entry.name}":`, err);
      }
    }
    return metas;
  }

  async readReadingProgressMap(): Promise<Record<string, number>> {
    try {
      const raw = await fs.readFile(this.config.readingProgressPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'number' && Number.isInteger(v) && v >= 1) {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  async getReadingProgress(paperId: string): Promise<number> {
    const map = await this.readReadingProgressMap();
    return map[paperId] ?? 1;
  }

  async setReadingProgress(paperId: string, page: number): Promise<void> {
    assertSafeId(paperId, 'paperId');
    const safePage = Math.max(1, Math.floor(page));
    const map = await this.readReadingProgressMap();
    map[paperId] = safePage;
    await atomicWriteJson(this.config.readingProgressPath, map);
  }

  async readAgentsConfig(): Promise<AgentsFile> {
    try {
      const raw = await fs.readFile(this.config.agentsPath, 'utf8');
      return AgentsFileSchema.parse(JSON.parse(raw));
    } catch {
      return DEFAULT_AGENTS_FILE;
    }
  }

  async writeAgentsConfig(agentsFile: AgentsFile): Promise<void> {
    const validated = AgentsFileSchema.parse(agentsFile);
    await atomicWriteJson(this.config.agentsPath, validated);
  }
}
