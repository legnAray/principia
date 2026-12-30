import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { decodeNote, NoteInputSchema, type PaperNote } from '@principia/shared';
import type { PaperNotes } from '../store/paper-notes.js';

const PaperParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/) });
const RevisionParams = PaperParams.extend({ revision: z.string().ulid() });
const operationId = (headers: Record<string, unknown>) =>
  z.string().ulid().optional().parse(headers['idempotency-key']);

export function registerNoteRoutes(app: FastifyInstance, notes: PaperNotes): void {
  const url = '/api/papers/:id/notes';
  app.get('/api/notes/recovered', async () => ({ papers: await notes.listRecoveries() }));
  app.get(url + '/recovery', async (req, reply) => {
    const { id } = PaperParams.parse(req.params);
    const archive = await notes.recovery(id);
    if (!archive) return reply.code(404).send({ error: 'No recovered notes for this paper.' });
    const section = (n: PaperNote) =>
      '## ' + n.dateModified + (n.page ? ' · Page ' + n.page : '') + '\n\n' + decodeNote(n.note);
    const sections = ['# ' + archive.title, ...archive.notes.map(section)];
    if (archive.history.length) {
      sections.push('# Previous local versions', ...archive.history.map((h) => section(h.saved)));
    }
    return reply
      .type('text/markdown; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="recovered-' + id + '.md"')
      .send(sections.join('\n\n---\n\n') + '\n');
  });
  app.delete(url + '/recovery', async (req, reply) => {
    const { id } = PaperParams.parse(req.params);
    await notes.deleteRecovery(id);
    return reply.code(204).send();
  });
  app.get('/api/notes/search', async (req) => {
    const { q } = z.object({ q: z.string().trim().min(1).max(256) }).parse(req.query);
    return notes.search(q);
  });
  app.get(url + '/history', async (req) => {
    const { id } = PaperParams.parse(req.params);
    return { history: await notes.history(id) };
  });
  app.delete(url + '/history', async (req, reply) => {
    const { id } = PaperParams.parse(req.params);
    await notes.clearHistory(id);
    return reply.code(204).send();
  });
  app.get(url, async (req) => {
    const { id } = PaperParams.parse(req.params);
    return notes.snapshot(id);
  });
  app.post(url, async (req, reply) => {
    const { id } = PaperParams.parse(req.params);
    const updated = await notes.change(
      id,
      null,
      NoteInputSchema.parse(req.body),
      operationId(req.headers),
    );
    return reply.code(201).send(updated);
  });
  app.put(url + '/:revision', async (req) => {
    const { id, revision } = RevisionParams.parse(req.params);
    return notes.change(id, revision, NoteInputSchema.parse(req.body), operationId(req.headers));
  });
  app.delete(url + '/:revision', async (req) => {
    const { id, revision } = RevisionParams.parse(req.params);
    return notes.change(id, revision, null, operationId(req.headers));
  });
}
