import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NoteInputSchema } from '@principia/shared';
import type { PaperNotes } from '../store/paper-notes.js';

const PaperParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/) });
const RevisionParams = PaperParams.extend({ revision: z.string().ulid() });

export function registerNoteRoutes(app: FastifyInstance, notes: PaperNotes): void {
  const url = '/api/papers/:id/notes';
  app.get(url, async (req) => {
    const { id } = PaperParams.parse(req.params);
    return { notes: await notes.list(id) };
  });
  app.post(url, async (req, reply) => {
    const { id } = PaperParams.parse(req.params);
    const updated = await notes.change(id, null, NoteInputSchema.parse(req.body));
    return reply.code(201).send({ notes: updated });
  });
  app.put(url + '/:revision', async (req) => {
    const { id, revision } = RevisionParams.parse(req.params);
    return { notes: await notes.change(id, revision, NoteInputSchema.parse(req.body)) };
  });
  app.delete(url + '/:revision', async (req) => {
    const { id, revision } = RevisionParams.parse(req.params);
    return { notes: await notes.change(id, revision, null) };
  });
}
