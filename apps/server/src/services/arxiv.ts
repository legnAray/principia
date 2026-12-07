import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { XMLParser } from 'fast-xml-parser';
import { ulid } from 'ulid';
import {
  buildArxivAbsUrl,
  buildArxivPdfUrl,
  normalizeAuthors,
  normalizeDateString,
  normalizeTags,
  parseArxivId,
  PRINCIPIA_VERSION,
  sanitizePdfFilename,
  type ImportArxivRequest,
  type PaperMeta,
} from '@principia/shared';
import { verifyPdfFile, type FsStore } from '../store/fs-store.js';
import type { SqliteIndex } from '../store/sqlite-index.js';
import { HttpError } from './library-service.js';

export const PRINCIPIA_USER_AGENT = `Principia/${PRINCIPIA_VERSION} (local academic paper manager)`;

export interface ParsedArxivMetadata {
  arxivId: string;
  title: string;
  authors: string[];
  publishedDate: string; // Strictly <published> earliest v1 date (YYYY-MM-DD)
}

interface RawAtomEntry {
  id?: string;
  title?: string;
  published?: string;
  updated?: string;
  author?: Array<{ name?: string }> | { name?: string };
}

export function parseArxivAtomXml(xml: string, canonicalArxivId: string): ParsedArxivMetadata {
  const parser = new XMLParser({
    ignoreAttributes: true,
    trimValues: true,
    parseTagValue: false,
  });

  const doc = parser.parse(xml) as {
    feed?: {
      entry?: RawAtomEntry | RawAtomEntry[];
    };
  };

  const rawEntries = doc?.feed?.entry;
  const entry = Array.isArray(rawEntries) ? rawEntries[0] : rawEntries;
  if (!entry) {
    throw new HttpError(404, `arXiv paper "${canonicalArxivId}" was not found.`);
  }

  const rawTitle = String(entry.title ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rawTitle || rawTitle.toLowerCase() === 'error') {
    throw new HttpError(404, `arXiv API returned an error for "${canonicalArxivId}".`);
  }

  // Strictly extract <published> (earliest v1 submission date), NEVER <updated>
  const rawPublished = String(entry.published ?? '').trim();
  const publishedDate = normalizeDateString(rawPublished);
  if (!publishedDate) {
    throw new HttpError(502, `arXiv metadata for "${canonicalArxivId}" is missing a valid <published> date.`);
  }

  const authorList = Array.isArray(entry.author)
    ? entry.author
    : entry.author
      ? [entry.author]
      : [];
  const authors = normalizeAuthors(
    authorList.map((a) => String(a?.name ?? '')),
  );

  return {
    arxivId: canonicalArxivId,
    title: rawTitle,
    authors,
    publishedDate,
  };
}

export class ArxivAlreadyExistsError extends HttpError {
  constructor(public readonly existingPaper: PaperMeta) {
    super(409, `Paper arXiv:${existingPaper.arxivId} is already in your library.`, 'ALREADY_EXISTS', {
      paper: existingPaper,
    });
  }
}

export class ArxivService {
  constructor(
    private readonly fsStore: FsStore,
    private readonly index: SqliteIndex,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async fetchMetadata(arxivId: string): Promise<ParsedArxivMetadata> {
    const queryUrl = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
    const res = await this.fetchFn(queryUrl, {
      method: 'GET',
      headers: {
        'User-Agent': PRINCIPIA_USER_AGENT,
        Accept: 'application/atom+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new HttpError(502, `arXiv metadata API failed with HTTP ${res.status}.`);
    }

    const xml = await res.text();
    return parseArxivAtomXml(xml, arxivId);
  }

  async importFromArxiv(req: ImportArxivRequest): Promise<PaperMeta> {
    const arxivId = parseArxivId(req.input);
    if (!arxivId) {
      throw new HttpError(400, `Could not parse a valid arXiv ID from "${req.input}".`);
    }

    // Duplicate check
    const existing = this.index.findActiveByArxivId(arxivId);
    if (existing) {
      throw new ArxivAlreadyExistsError(existing);
    }

    const metaInfo = await this.fetchMetadata(arxivId);

    // Validate optional folder IDs
    let validFolderIds: string[] = [];
    if (req.folderIds && req.folderIds.length > 0) {
      const taxonomy = await this.fsStore.readTaxonomy();
      const activeSet = new Set(
        taxonomy.folders.filter((f) => f.deletedAt === null).map((f) => f.id),
      );
      validFolderIds = Array.from(new Set(req.folderIds.filter((fid) => activeSet.has(fid))));
    }
    const tags = normalizeTags(req.tags ?? []);

    // Download latest PDF (unversioned URL redirects/serves latest version)
    const pdfUrl = buildArxivPdfUrl(arxivId);
    const pdfRes = await this.fetchFn(pdfUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': PRINCIPIA_USER_AGENT,
        Accept: 'application/pdf',
      },
      signal: AbortSignal.timeout(60_000),
    });

    if (!pdfRes.ok || !pdfRes.body) {
      throw new HttpError(502, `Failed to download arXiv PDF (${pdfUrl}): HTTP ${pdfRes.status}.`);
    }

    const id = ulid();
    const pdfFilename = sanitizePdfFilename(metaInfo.title);
    const paperDir = this.fsStore.getPaperDir(id);
    await fs.mkdir(paperDir, { recursive: true });

    const tmpPdf = path.join(paperDir, `.download.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const finalPdf = path.join(paperDir, pdfFilename);

    try {
      const nodeStream = Readable.fromWeb(
        pdfRes.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
      );
      await pipeline(nodeStream, fsSync.createWriteStream(tmpPdf));
      await verifyPdfFile(tmpPdf, 1025);
      await fs.rename(tmpPdf, finalPdf);
    } catch (err) {
      await fs.rm(paperDir, { recursive: true, force: true }).catch(() => {});
      throw new HttpError(
        502,
        `Downloaded arXiv PDF failed validation: ${(err as Error).message}`,
      );
    }

    const now = new Date().toISOString();
    const paperMeta: PaperMeta = {
      schemaVersion: 1,
      id,
      title: metaInfo.title,
      authors: metaInfo.authors,
      publishedDate: metaInfo.publishedDate,
      source: 'arxiv',
      arxivId,
      sourceUrl: buildArxivAbsUrl(arxivId),
      pdfFilename,
      folderIds: validFolderIds,
      tags,
      readStatus: req.readStatus ?? 'not_reading',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    await this.fsStore.writePaperMeta(paperMeta);
    this.index.upsertPaper(paperMeta);
    return paperMeta;
  }
}
