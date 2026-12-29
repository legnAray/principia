import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ulid } from 'ulid';
import { encodeNote, PaperNoteSchema, type NoteInput, type PaperNote } from '@principia/shared';
import { HttpError } from '../services/library-service.js';
import { atomicWriteJson, type FsStore } from './fs-store.js';

const NoteFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    paperId: z.string().min(1),
    notes: z.array(PaperNoteSchema),
    retired: z.array(z.string().ulid()),
  })
  .strict();
export type NoteFile = z.infer<typeof NoteFileSchema>;

export function parseNoteFile(paperId: string, json: string): NoteFile {
  const file = NoteFileSchema.parse(JSON.parse(json));
  if (file.paperId !== paperId || file.notes.some((note) => note.parentItem !== paperId)) {
    throw new Error('Notes belong to a different paper.');
  }
  return file;
}

// An edit retires exactly the revision the user saw. Two offline edits of the
// same note survive as siblings, independent of wall clocks and sync order.
// Only revision IDs survive deletion, never the body of a removed note.
export function mergeNoteFiles(local: NoteFile, others: NoteFile[]): NoteFile {
  const files = [local, ...others];
  const retired = new Set(files.flatMap((file) => file.retired));
  const live = new Map<string, PaperNote>();
  for (const { notes } of files) {
    for (const note of notes) {
      if (retired.has(note.revision)) continue;
      const previous = live.get(note.revision);
      if (previous && JSON.stringify(previous) !== JSON.stringify(note)) {
        throw new Error('Inconsistent note revision. No notes were overwritten.');
      }
      live.set(note.revision, note);
    }
  }
  return {
    schemaVersion: 1,
    paperId: local.paperId,
    notes: [...live.values()].sort((a, b) => a.revision.localeCompare(b.revision)),
    retired: [...retired].sort(),
  };
}

export class PaperNotes {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly store: FsStore) {}

  private filePath(id: string): string {
    return path.join(this.store.getPaperDir(id), '.meta', 'notes.json');
  }

  private async checkPaper(id: string): Promise<void> {
    const meta = await this.store.readPaperMeta(id);
    if (!meta || meta.deletedAt !== null) throw new HttpError(404, 'Paper not found.');
  }

  async read(id: string): Promise<NoteFile> {
    try {
      return parseNoteFile(id, await fs.readFile(this.filePath(id), 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      return { schemaVersion: 1, paperId: id, notes: [], retired: [] };
    }
  }

  async list(id: string): Promise<PaperNote[]> {
    await this.checkPaper(id);
    return (await this.read(id)).notes;
  }

  // Serialize read-modify-write operations per paper, including incoming sync.
  // Network calls run outside the queue so that editing stays responsive.
  private async exclusive<T>(id: string, action: () => Promise<T>): Promise<T> {
    const current = (this.pending.get(id) ?? Promise.resolve()).then(action, action);
    this.pending.set(id, current);
    try {
      return await current;
    } finally {
      if (this.pending.get(id) === current) this.pending.delete(id);
    }
  }

  async change(id: string, revision: string | null, input: NoteInput | null): Promise<PaperNote[]> {
    return this.exclusive(id, async () => {
      await this.checkPaper(id);
      const file = await this.read(id);
      const old = file.notes.find((n) => n.revision === revision);
      if (revision && !old) {
        throw new HttpError(409, 'This version was edited or deleted elsewhere.', 'STALE_NOTE');
      }
      if (old) file.retired.push(old.revision);
      if (input) {
        const now = new Date().toISOString();
        file.notes.push({
          itemType: 'note',
          key: old?.key ?? ulid(),
          parentItem: id,
          note: encodeNote(input.text),
          page: input.page,
          dateAdded: old?.dateAdded ?? now,
          dateModified: now,
          revision: ulid(),
        });
      }
      const updated = mergeNoteFiles(file, []);
      await atomicWriteJson(this.filePath(id), updated);
      return updated.notes;
    });
  }

  async merge(id: string, incoming: NoteFile[]): Promise<NoteFile> {
    return this.exclusive(id, async () => {
      await this.checkPaper(id);
      const local = await this.read(id);
      const merged = mergeNoteFiles(local, incoming);
      if (JSON.stringify(merged) !== JSON.stringify(local)) {
        await atomicWriteJson(this.filePath(id), merged);
      }
      return merged;
    });
  }

  async removeForPaper(id: string): Promise<void> {
    await this.exclusive(id, () => fs.rm(this.filePath(id), { force: true }));
  }
}
