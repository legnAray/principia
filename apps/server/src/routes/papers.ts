import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ImportArxivRequestSchema,
  ImportLocalJsonRequestSchema,
  ReadStatusSchema,
  UpdatePaperRequestSchema,
} from '@principia/shared';
import { HttpError, type LibraryService } from '../services/library-service.js';
import { ArxivAlreadyExistsError, type ArxivService } from '../services/arxiv.js';

function parseStringArrayField(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v));
      }
    } catch {
      // fallback to comma split
    }
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const QueryPapersSchema = z.object({
  folderId: z.string().optional(),
  includeSubfolders: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? true : v === 'true')),
  tag: z.string().optional(),
  readStatus: ReadStatusSchema.optional(),
  q: z.string().optional(),
  sort: z.enum(['publishedDate', 'createdAt', 'title']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

const ProgressBodySchema = z.object({
  page: z.number().int().min(1),
});

export function registerPaperRoutes(
  app: FastifyInstance,
  library: LibraryService,
  arxivService: ArxivService,
): void {
  app.post('/api/papers/import-arxiv', async (req, reply) => {
    const body = ImportArxivRequestSchema.parse(req.body);
    try {
      const meta = await arxivService.importFromArxiv(body);
      return reply.code(201).send(meta);
    } catch (err) {
      if (err instanceof ArxivAlreadyExistsError) {
        return reply.code(409).send({
          error: err.message,
          code: 'ALREADY_EXISTS',
          paper: err.existingPaper,
        });
      }
      throw err;
    }
  });
  app.get('/api/papers', async (req) => {
    const query = QueryPapersSchema.parse(req.query);
    return library.listPapers(query);
  });

  app.get<{ Params: { id: string } }>('/api/papers/:id', async (req) => {
    return library.getPaperDetail(req.params.id);
  });

  app.get<{ Params: { id: string } }>('/api/papers/:id/pdf', async (req, reply) => {
    const { pdfPath, meta } = await library.getPaperPdfPath(req.params.id);
    const stat = await fs.stat(pdfPath);
    const totalSize = stat.size;
    const encodedName = encodeURIComponent(meta.pdfFilename);

    reply.header('Content-Type', 'application/pdf');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
    reply.header('Cache-Control', 'no-cache');

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        reply.code(416).header('Content-Range', `bytes */${totalSize}`);
        return reply.send();
      }

      let start: number;
      let end: number;
      if (match[1] === '' && match[2] !== '') {
        // suffix bytes
        const suffix = Number(match[2]);
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? totalSize - 1 : Number(match[2]);
      }

      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        end >= totalSize ||
        start > end
      ) {
        reply.code(416).header('Content-Range', `bytes */${totalSize}`);
        return reply.send();
      }

      const chunkSize = end - start + 1;
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      reply.header('Content-Length', String(chunkSize));
      return reply.send(fsSync.createReadStream(pdfPath, { start, end }));
    }

    reply.code(200);
    reply.header('Content-Length', String(totalSize));
    return reply.send(fsSync.createReadStream(pdfPath));
  });

  app.post('/api/papers/import-local', async (req, reply) => {
    if (req.isMultipart()) {
      const fields: Record<string, string> = {};
      let tempFilePath: string | null = null;
      let originalFilename: string | undefined;

      try {
        for await (const part of req.parts()) {
          if (part.type === 'file') {
            if (tempFilePath) {
              // Drain extra files cleanly
              part.file.resume();
              continue;
            }
            originalFilename = part.filename;
            tempFilePath = path.join(
              os.tmpdir(),
              `principia-upload-${process.pid}-${crypto.randomBytes(8).toString('hex')}.pdf`,
            );
            await pipeline(part.file, fsSync.createWriteStream(tempFilePath));
          } else {
            fields[part.fieldname] = String(part.value ?? '');
          }
        }

        if (!tempFilePath) {
          throw new HttpError(400, 'Missing PDF file in multipart upload.');
        }

        const parsedReadStatus = fields.readStatus
          ? ReadStatusSchema.parse(fields.readStatus)
          : undefined;
        const meta = await library.importLocalFromTempFile(tempFilePath, originalFilename, {
          title: fields.title ?? '',
          authors: parseStringArrayField(fields.authors),
          publishedDate: fields.publishedDate ?? '',
          folderIds: parseStringArrayField(fields.folderIds),
          tags: parseStringArrayField(fields.tags),
          readStatus: parsedReadStatus,
        });
        return reply.code(201).send(meta);
      } finally {
        if (tempFilePath) {
          await fs.rm(tempFilePath, { force: true }).catch(() => {});
        }
      }
    }

    const body = ImportLocalJsonRequestSchema.parse(req.body);
    const meta = await library.importLocalByPath(body.sourcePath, {
      title: body.title,
      authors: body.authors,
      publishedDate: body.publishedDate,
      folderIds: body.folderIds,
      tags: body.tags,
      readStatus: body.readStatus,
    });
    return reply.code(201).send(meta);
  });

  app.patch<{ Params: { id: string } }>('/api/papers/:id', async (req) => {
    const patch = UpdatePaperRequestSchema.parse(req.body);
    return library.updatePaper(req.params.id, patch);
  });

  app.delete<{ Params: { id: string } }>('/api/papers/:id', async (req, reply) => {
    await library.deletePaper(req.params.id);
    return reply.code(204).send();
  });

  app.put<{ Params: { id: string } }>('/api/papers/:id/progress', async (req) => {
    const body = ProgressBodySchema.parse(req.body);
    return library.setReadingProgress(req.params.id, body.page);
  });
}
