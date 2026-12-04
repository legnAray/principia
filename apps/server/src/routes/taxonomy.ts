import type { FastifyInstance } from 'fastify';
import {
  CreateFolderRequestSchema,
  UpdateFolderRequestSchema,
} from '@principia/shared';
import type { LibraryService } from '../services/library-service.js';

export function registerTaxonomyRoutes(
  app: FastifyInstance,
  library: LibraryService,
): void {
  app.get('/api/folders', async () => {
    return { folders: library.listFolders() };
  });

  app.post('/api/folders', async (req, reply) => {
    const body = CreateFolderRequestSchema.parse(req.body);
    const folder = await library.createFolder(body.name, body.parentId ?? null);
    return reply.code(201).send(folder);
  });

  app.patch<{ Params: { id: string } }>('/api/folders/:id', async (req) => {
    const body = UpdateFolderRequestSchema.parse(req.body);
    return library.updateFolder(req.params.id, body);
  });

  app.delete<{ Params: { id: string } }>('/api/folders/:id', async (req) => {
    return library.deleteFolder(req.params.id);
  });

  app.get('/api/tags', async () => {
    return { tags: library.listTags() };
  });
}
