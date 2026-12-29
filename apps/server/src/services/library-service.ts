import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { ulid } from 'ulid';
import {
  normalizeAuthors,
  normalizeDateString,
  normalizeTags,
  sanitizePdfFilename,
  type Folder,
  type PaperDetail,
  type PaperMeta,
  type ReadStatus,
  type UpdateFolderRequest,
  type UpdatePaperRequest,
} from '@principia/shared';
import { expandHomePath } from '../config.js';
import type { PaperNotes } from '../store/paper-notes.js';
import { verifyPdfFile, type FsStore } from '../store/fs-store.js';
import type { PaperQueryOptions, SqliteIndex, FolderWithCount } from '../store/sqlite-index.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface LocalImportFields {
  title: string;
  authors: string[];
  publishedDate: string;
  folderIds?: string[];
  tags?: string[];
  readStatus?: ReadStatus;
}

export class LibraryService {
  constructor(
    public readonly fsStore: FsStore,
    public readonly index: SqliteIndex,
    private readonly notes: PaperNotes,
  ) {}

  async rebuildIndex(): Promise<{ papers: number; folders: number }> {
    return this.index.rebuildFromDisk(this.fsStore);
  }

  listPapers(query: PaperQueryOptions): {
    papers: PaperMeta[];
    counts: { total: number; unfiled: number; byReadStatus: Record<ReadStatus, number> };
  } {
    const papers = this.index.queryPapers(query);
    const counts = this.index.countActivePapers();
    return { papers, counts };
  }

  async getPaperDetail(paperId: string): Promise<PaperDetail> {
    const meta = this.index.getActivePaperById(paperId);
    if (!meta) {
      throw new HttpError(404, `Paper "${paperId}" not found.`);
    }
    const lastPage = await this.fsStore.getReadingProgress(paperId);
    return {
      ...meta,
      lastPage,
      paperDir: this.fsStore.getPaperDir(paperId),
    };
  }

  async getPaperPdfPath(paperId: string): Promise<{ pdfPath: string; meta: PaperMeta }> {
    const meta = this.index.getActivePaperById(paperId);
    if (!meta) {
      throw new HttpError(404, `Paper "${paperId}" not found.`);
    }
    const pdfPath = this.fsStore.getPaperPdfPath(meta);
    try {
      await fs.access(pdfPath);
    } catch {
      throw new HttpError(404, `PDF file "${meta.pdfFilename}" is missing on disk.`);
    }
    return { pdfPath, meta };
  }

  private async validateFolderIds(folderIds: string[] | undefined): Promise<string[]> {
    if (!folderIds || folderIds.length === 0) return [];
    const taxonomy = await this.fsStore.readTaxonomy();
    const activeSet = new Set(
      taxonomy.folders.filter((f) => f.deletedAt === null).map((f) => f.id),
    );
    const deduped = Array.from(new Set(folderIds.filter((id) => activeSet.has(id))));
    return deduped;
  }

  private validateLocalFields(fields: LocalImportFields): {
    title: string;
    authors: string[];
    publishedDate: string;
    tags: string[];
  } {
    const title = fields.title.trim().replace(/\s+/g, ' ');
    if (!title) {
      throw new HttpError(400, 'Paper title is required.');
    }
    const publishedDate = normalizeDateString(fields.publishedDate);
    if (!publishedDate) {
      throw new HttpError(
        400,
        `Invalid publishedDate "${fields.publishedDate}". Expected YYYY-MM-DD (or YYYY-MM / YYYY).`,
      );
    }
    const authors = normalizeAuthors(fields.authors ?? []);
    const tags = normalizeTags(fields.tags ?? []);
    return { title, authors, publishedDate, tags };
  }

  async importLocalByPath(
    sourcePath: string,
    fields: LocalImportFields,
  ): Promise<PaperMeta> {
    if (!sourcePath || sourcePath.includes('\0')) {
      throw new HttpError(400, 'Invalid sourcePath.');
    }
    const resolvedSource = path.resolve(expandHomePath(sourcePath.trim()));

    // Check symlink & file stats cleanly
    let stat: fsSync.Stats;
    try {
      stat = await fs.stat(resolvedSource);
    } catch {
      throw new HttpError(400, `Source file does not exist: ${resolvedSource}`);
    }
    if (!stat.isFile()) {
      throw new HttpError(400, `Source path is not a regular file: ${resolvedSource}`);
    }
    if (!resolvedSource.toLowerCase().endsWith('.pdf')) {
      // Allow non-.pdf extension only if header is valid %PDF-? Spec §2.4 says enforce extension checks during local PDF import
      throw new HttpError(400, 'Source file must have a .pdf extension.');
    }

    try {
      await verifyPdfFile(resolvedSource, 16);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }

    const cleaned = this.validateLocalFields(fields);
    const folderIds = await this.validateFolderIds(fields.folderIds);
    const id = ulid();
    const pdfFilename = sanitizePdfFilename(cleaned.title);
    const paperDir = this.fsStore.getPaperDir(id);
    await fs.mkdir(paperDir, { recursive: true });

    const tmpPdf = path.join(paperDir, `.copy.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const finalPdf = path.join(paperDir, pdfFilename);

    try {
      await fs.copyFile(resolvedSource, tmpPdf);
      await verifyPdfFile(tmpPdf, 16);
      await fs.rename(tmpPdf, finalPdf);
    } catch (err) {
      await fs.rm(paperDir, { recursive: true, force: true }).catch(() => {});
      throw err instanceof HttpError ? err : new HttpError(500, (err as Error).message);
    }

    const now = new Date().toISOString();
    const meta: PaperMeta = {
      schemaVersion: 1,
      id,
      title: cleaned.title,
      authors: cleaned.authors,
      publishedDate: cleaned.publishedDate,
      source: 'local',
      arxivId: null,
      sourceUrl: null,
      pdfFilename,
      folderIds,
      tags: cleaned.tags,
      readStatus: fields.readStatus ?? 'not_reading',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    await this.fsStore.writePaperMeta(meta);
    this.index.upsertPaper(meta);
    return meta;
  }

  async importLocalFromTempFile(
    tempFilePath: string,
    originalFilename: string | undefined,
    fields: LocalImportFields,
  ): Promise<PaperMeta> {
    if (originalFilename && !originalFilename.toLowerCase().endsWith('.pdf')) {
      throw new HttpError(400, 'Uploaded file must be a .pdf file.');
    }

    const cleaned = this.validateLocalFields(fields);
    const folderIds = await this.validateFolderIds(fields.folderIds);
    try {
      await verifyPdfFile(tempFilePath, 16);
    } catch (err) {
      throw new HttpError(400, `Invalid uploaded PDF: ${(err as Error).message}`);
    }

    const id = ulid();
    const pdfFilename = sanitizePdfFilename(cleaned.title);
    const paperDir = this.fsStore.getPaperDir(id);
    await fs.mkdir(paperDir, { recursive: true });

    const tmpPdf = path.join(paperDir, `.copy.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const finalPdf = path.join(paperDir, pdfFilename);

    try {
      await fs.copyFile(tempFilePath, tmpPdf);
      await fs.rename(tmpPdf, finalPdf);
    } catch (err) {
      await fs.rm(paperDir, { recursive: true, force: true }).catch(() => {});
      throw new HttpError(500, `Failed to store uploaded PDF: ${(err as Error).message}`);
    }

    const now = new Date().toISOString();
    const meta: PaperMeta = {
      schemaVersion: 1,
      id,
      title: cleaned.title,
      authors: cleaned.authors,
      publishedDate: cleaned.publishedDate,
      source: 'local',
      arxivId: null,
      sourceUrl: null,
      pdfFilename,
      folderIds,
      tags: cleaned.tags,
      readStatus: fields.readStatus ?? 'not_reading',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    await this.fsStore.writePaperMeta(meta);
    this.index.upsertPaper(meta);
    return meta;
  }

  async importLocalFromStream(
    fileStream: Readable,
    originalFilename: string | undefined,
    fields: LocalImportFields,
  ): Promise<PaperMeta> {
    if (originalFilename && !originalFilename.toLowerCase().endsWith('.pdf')) {
      throw new HttpError(400, 'Uploaded file must be a .pdf file.');
    }

    const cleaned = this.validateLocalFields(fields);
    const folderIds = await this.validateFolderIds(fields.folderIds);
    const id = ulid();
    const pdfFilename = sanitizePdfFilename(cleaned.title);
    const paperDir = this.fsStore.getPaperDir(id);
    await fs.mkdir(paperDir, { recursive: true });

    const tmpPdf = path.join(paperDir, `.copy.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const finalPdf = path.join(paperDir, pdfFilename);

    try {
      await pipeline(fileStream, fsSync.createWriteStream(tmpPdf));
      await verifyPdfFile(tmpPdf, 16);
      await fs.rename(tmpPdf, finalPdf);
    } catch (err) {
      await fs.rm(paperDir, { recursive: true, force: true }).catch(() => {});
      throw new HttpError(400, `Invalid uploaded PDF: ${(err as Error).message}`);
    }

    const now = new Date().toISOString();
    const meta: PaperMeta = {
      schemaVersion: 1,
      id,
      title: cleaned.title,
      authors: cleaned.authors,
      publishedDate: cleaned.publishedDate,
      source: 'local',
      arxivId: null,
      sourceUrl: null,
      pdfFilename,
      folderIds,
      tags: cleaned.tags,
      readStatus: fields.readStatus ?? 'not_reading',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    await this.fsStore.writePaperMeta(meta);
    this.index.upsertPaper(meta);
    return meta;
  }

  async updatePaper(paperId: string, patch: UpdatePaperRequest): Promise<PaperMeta> {
    const existing = await this.fsStore.readPaperMeta(paperId);
    if (!existing || existing.deletedAt !== null) {
      throw new HttpError(404, `Paper "${paperId}" not found.`);
    }

    const nextTitle =
      patch.title !== undefined ? patch.title.trim().replace(/\s+/g, ' ') : existing.title;
    if (!nextTitle) {
      throw new HttpError(400, 'Paper title cannot be empty.');
    }

    let nextPublishedDate = existing.publishedDate;
    if (patch.publishedDate !== undefined) {
      const normalized = normalizeDateString(patch.publishedDate);
      if (!normalized) {
        throw new HttpError(400, `Invalid publishedDate "${patch.publishedDate}".`);
      }
      nextPublishedDate = normalized;
    }

    const nextAuthors =
      patch.authors !== undefined ? normalizeAuthors(patch.authors) : existing.authors;
    const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const nextFolderIds =
      patch.folderIds !== undefined
        ? await this.validateFolderIds(patch.folderIds)
        : existing.folderIds;

    let nextPdfFilename = existing.pdfFilename;
    if (patch.title !== undefined) {
      const candidateFilename = sanitizePdfFilename(nextTitle);
      if (candidateFilename !== existing.pdfFilename) {
        const oldPath = this.fsStore.getPaperPdfPath(existing);
        const newPath = path.join(this.fsStore.getPaperDir(existing.id), candidateFilename);
        try {
          await fs.access(oldPath);
          await fs.rename(oldPath, newPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            throw err;
          }
        }
        nextPdfFilename = candidateFilename;
      }
    }

    const updated: PaperMeta = {
      ...existing,
      title: nextTitle,
      authors: nextAuthors,
      publishedDate: nextPublishedDate,
      folderIds: nextFolderIds,
      tags: nextTags,
      readStatus: patch.readStatus ?? existing.readStatus ?? 'not_reading',
      pdfFilename: nextPdfFilename,
      updatedAt: new Date().toISOString(),
    };

    await this.fsStore.writePaperMeta(updated);
    this.index.upsertPaper(updated);
    return updated;
  }

  async deletePaper(paperId: string): Promise<void> {
    const existing = await this.fsStore.readPaperMeta(paperId);
    if (!existing || existing.deletedAt !== null) {
      throw new HttpError(404, `Paper "${paperId}" not found.`);
    }

    const now = new Date().toISOString();
    const tombstoned: PaperMeta = {
      ...existing,
      deletedAt: now,
      updatedAt: now,
    };

    await this.fsStore.writePaperMeta(tombstoned);
    // Remove local PDF to reclaim disk space while keeping tombstone .meta/meta.json
    const pdfPath = this.fsStore.getPaperPdfPath(existing);
    await fs.rm(pdfPath, { force: true }).catch(() => {});

    this.index.upsertPaper(tombstoned);
    await this.notes.removeForPaper(paperId);
  }

  async setReadingProgress(paperId: string, page: number): Promise<{ page: number }> {
    const existing = this.index.getActivePaperById(paperId);
    if (!existing) {
      throw new HttpError(404, `Paper "${paperId}" not found.`);
    }
    const safePage = Math.max(1, Math.floor(page));
    await this.fsStore.setReadingProgress(paperId, safePage);
    return { page: safePage };
  }

  listFolders(): FolderWithCount[] {
    return this.index.listActiveFoldersWithCounts();
  }

  listTags() {
    return this.index.listTags();
  }

  async createFolder(name: string, parentId: string | null = null): Promise<Folder> {
    const cleanedName = name.trim().replace(/\s+/g, ' ');
    if (!cleanedName) {
      throw new HttpError(400, 'Folder name is required.');
    }

    const taxonomy = await this.fsStore.readTaxonomy();
    if (parentId !== null) {
      const parent = taxonomy.folders.find((f) => f.id === parentId && f.deletedAt === null);
      if (!parent) {
        throw new HttpError(400, `Parent folder "${parentId}" does not exist.`);
      }
    }

    const now = new Date().toISOString();
    const folder: Folder = {
      id: `fld_${ulid()}`,
      name: cleanedName,
      parentId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    taxonomy.folders.push(folder);
    await this.fsStore.writeTaxonomy(taxonomy);
    this.index.syncFolders(taxonomy);
    return folder;
  }

  async updateFolder(folderId: string, patch: UpdateFolderRequest): Promise<Folder> {
    const taxonomy = await this.fsStore.readTaxonomy();
    const target = taxonomy.folders.find((f) => f.id === folderId && f.deletedAt === null);
    if (!target) {
      throw new HttpError(404, `Folder "${folderId}" not found.`);
    }

    if (patch.name !== undefined) {
      const cleaned = patch.name.trim().replace(/\s+/g, ' ');
      if (!cleaned) {
        throw new HttpError(400, 'Folder name cannot be empty.');
      }
      target.name = cleaned;
    }

    if (patch.parentId !== undefined) {
      const newParentId = patch.parentId;
      if (newParentId !== null) {
        if (newParentId === folderId) {
          throw new HttpError(400, 'A folder cannot be its own parent.');
        }
        const activeMap = new Map(
          taxonomy.folders.filter((f) => f.deletedAt === null).map((f) => [f.id, f]),
        );
        if (!activeMap.has(newParentId)) {
          throw new HttpError(400, `Parent folder "${newParentId}" not found.`);
        }
        // Prevent cycles: walk ancestors of newParentId
        let cursor: string | null = newParentId;
        const visited = new Set<string>();
        while (cursor) {
          if (cursor === folderId) {
            throw new HttpError(400, 'Cannot move folder inside one of its descendants.');
          }
          if (visited.has(cursor)) break;
          visited.add(cursor);
          cursor = activeMap.get(cursor)?.parentId ?? null;
        }
      }
      target.parentId = newParentId;
    }

    target.updatedAt = new Date().toISOString();
    await this.fsStore.writeTaxonomy(taxonomy);
    this.index.syncFolders(taxonomy);
    return target;
  }

  async deleteFolder(folderId: string): Promise<{ deletedFolderIds: string[] }> {
    const taxonomy = await this.fsStore.readTaxonomy();
    const target = taxonomy.folders.find((f) => f.id === folderId && f.deletedAt === null);
    if (!target) {
      throw new HttpError(404, `Folder "${folderId}" not found.`);
    }

    // Collect folder and all active descendants
    const toDelete = new Set<string>([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of taxonomy.folders) {
        if (f.deletedAt === null && f.parentId && toDelete.has(f.parentId) && !toDelete.has(f.id)) {
          toDelete.add(f.id);
          grew = true;
        }
      }
    }

    const now = new Date().toISOString();
    for (const f of taxonomy.folders) {
      if (toDelete.has(f.id)) {
        f.deletedAt = now;
        f.updatedAt = now;
      }
    }

    await this.fsStore.writeTaxonomy(taxonomy);
    this.index.syncFolders(taxonomy);

    // Detach deleted folders from any affected active papers (never delete the papers!)
    const metas = await this.fsStore.listAllPaperMetas();
    for (const meta of metas) {
      if (meta.deletedAt !== null) continue;
      const filtered = meta.folderIds.filter((id) => !toDelete.has(id));
      if (filtered.length !== meta.folderIds.length) {
        const updated: PaperMeta = {
          ...meta,
          folderIds: filtered,
          updatedAt: now,
        };
        await this.fsStore.writePaperMeta(updated);
        this.index.upsertPaper(updated);
      }
    }

    return { deletedFolderIds: Array.from(toDelete) };
  }
}
