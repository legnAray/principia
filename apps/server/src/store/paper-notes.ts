import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ulid } from 'ulid';
import {
  decodeNote,
  encodeNote,
  NoteHistoryEntrySchema,
  noteTitle,
  PaperNoteSchema,
  type NoteHistoryEntry,
  type NoteSearchHit,
  type NoteInput,
  type PaperNote,
  type PaperMeta,
} from '@principia/shared';
import { HttpError } from '../services/library-service.js';
import type { SqliteIndex } from './sqlite-index.js';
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

const RecoverySchema = z.object({
  paperId: z.string(),
  title: z.string(),
  notes: z.array(PaperNoteSchema),
  history: z.array(NoteHistoryEntrySchema),
});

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

  constructor(
    private readonly store: FsStore,
    private readonly index: SqliteIndex,
  ) {}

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

  async snapshot(id: string) {
    await this.checkPaper(id);
    const { notes, retired } = await this.read(id);
    return { notes, retired };
  }

  async list(id: string): Promise<PaperNote[]> {
    return (await this.snapshot(id)).notes;
  }

  private historyPath(id: string) {
    this.store.getPaperDir(id); // Validate the identifier before using it in a path.
    return path.join(this.store.config.localDir, 'note-history', id + '.json');
  }

  async clearHistory(id: string) {
    return this.exclusive(id, async () => {
      await this.checkPaper(id);
      await fs.rm(this.historyPath(id), { force: true });
    });
  }

  async history(id: string): Promise<NoteHistoryEntry[]> {
    await this.checkPaper(id);
    return this.readHistory(id);
  }

  private async readHistory(id: string): Promise<NoteHistoryEntry[]> {
    try {
      const entries = z
        .array(NoteHistoryEntrySchema)
        .parse(JSON.parse(await fs.readFile(this.historyPath(id), 'utf8')));
      if (entries.some(({ saved }) => saved.parentItem !== id))
        throw new Error('Invalid note history.');
      return entries;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  // History is private to this installation. Never put old or deleted text in a sync snapshot.
  private async archive(id: string, removed: PaperNote[], reason: NoteHistoryEntry['reason']) {
    if (!removed.length) return;
    const previous = await this.history(id);
    const archivedAt = new Date().toISOString();
    const entries = removed.map((saved) => ({ saved, archivedAt, reason })).concat(previous);
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    const kept = entries
      .filter(({ saved }) => {
        const count = counts.get(saved.key) ?? 0;
        if (seen.has(saved.revision) || count >= 30) return false;
        seen.add(saved.revision);
        counts.set(saved.key, count + 1);
        return true;
      })
      .slice(0, 200);
    await atomicWriteJson(this.historyPath(id), kept, 0o600);
  }

  async search(query: string) {
    const needle = query.toLowerCase();
    const hits: NoteSearchHit[] = [];
    let skipped = 0;
    const papers = this.index.queryPapers();
    papers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // Bound concurrent filesystem work, and never send full notes in search results.
    for (let i = 0; i < papers.length; i += 12) {
      const groups = await Promise.all(
        papers.slice(i, i + 12).map(async (paper) => {
          try {
            const { notes } = await this.read(paper.id);
            return notes.flatMap((note) => {
              const text = decodeNote(note.note);
              const at = text.toLowerCase().indexOf(needle);
              if (at < 0) return [];
              return [
                {
                  paperId: paper.id,
                  paperTitle: paper.title,
                  key: note.key,
                  revision: note.revision,
                  page: note.page,
                  title: noteTitle(text),
                  excerpt: text.slice(Math.max(0, at - 45), at + needle.length + 85),
                },
              ];
            });
          } catch {
            skipped++;
            return [];
          }
        }),
      );
      hits.push(...groups.flat());
      if (hits.length > 100) break;
    }
    return { hits: hits.slice(0, 100), truncated: hits.length > 100, skipped };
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

  async change(id: string, revision: string | null, input: NoteInput | null, operationId?: string) {
    return this.exclusive(id, async () => {
      await this.checkPaper(id);
      const file = await this.read(id);
      // A request's ID is its resulting revision. The existing retirement set
      // prevents a retry from resurrecting a later edited or deleted note.
      if (operationId) {
        const existing = file.notes.find((n) => n.revision === operationId);
        if (existing) {
          if (!input || existing.note !== encodeNote(input.text) || existing.page !== input.page) {
            throw new HttpError(
              409,
              'This save already completed with different content.',
              'NOTE_REQUEST_MISMATCH',
            );
          }
          return { notes: file.notes, retired: file.retired, savedRevision: operationId };
        }
        if (file.retired.includes(operationId)) {
          throw new HttpError(
            409,
            'This change was already applied and is no longer current.',
            'STALE_NOTE',
          );
        }
      }
      const old = file.notes.find((n) => n.revision === revision);
      if (revision && !old) {
        throw new HttpError(409, 'This version was edited or deleted elsewhere.', 'STALE_NOTE');
      }
      if (old) {
        await this.archive(id, [old], input ? 'edit' : 'delete');
        file.retired.push(old.revision);
      }
      const savedRevision = input ? (operationId ?? ulid()) : null;
      if (!input && operationId) file.retired.push(operationId);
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
          revision: savedRevision!,
        });
      }
      const updated = mergeNoteFiles(file, []);
      await atomicWriteJson(this.filePath(id), updated);
      return { notes: updated.notes, retired: updated.retired, savedRevision };
    });
  }

  async merge(id: string, incoming: NoteFile[]): Promise<NoteFile> {
    return this.exclusive(id, async () => {
      await this.checkPaper(id);
      const local = await this.read(id);
      const merged = mergeNoteFiles(local, incoming);
      if (JSON.stringify(merged) !== JSON.stringify(local)) {
        const retained = new Set(merged.notes.map((n) => n.revision));
        await this.archive(
          id,
          local.notes.filter((n) => !retained.has(n.revision)),
          'sync',
        );
        await atomicWriteJson(this.filePath(id), merged);
      }
      return merged;
    });
  }

  private async removeFiles(id: string) {
    await fs.rm(this.filePath(id), { force: true });
    await fs.rm(this.historyPath(id), { force: true });
  }

  // Record the deletion boundary in the same queue as local saves. A later
  // sync can distinguish the deleted versions from work on another device.
  async deleteWithPaper(tombstone: PaperMeta) {
    const { id } = tombstone;
    await this.exclusive(id, async () => {
      await this.checkPaper(id);
      const file = await this.read(id);
      const seen = [...file.retired, ...file.notes.map((n) => n.revision)];
      await this.store.writePaperMeta({ ...tombstone, deletedNoteRevisions: seen });
      await this.removeFiles(id);
    });
  }

  private recoveryPath(id: string) {
    this.store.getPaperDir(id);
    return path.join(this.store.config.localDir, 'recovered-notes', id + '.json');
  }

  async recovery(id: string) {
    try {
      const data = RecoverySchema.parse(
        JSON.parse(await fs.readFile(this.recoveryPath(id), 'utf8')),
      );
      if (
        data.paperId !== id ||
        data.notes.some((n) => n.parentItem !== id) ||
        data.history.some((entry) => entry.saved.parentItem !== id)
      ) {
        throw new Error('Recovered notes belong to a different paper.');
      }
      return data;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async listRecoveries() {
    const dir = path.join(this.store.config.localDir, 'recovered-notes');
    const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    const result = [];
    for (const name of names) {
      if (!/^[A-Za-z0-9_-]{4,64}\.json$/.test(name)) continue;
      const archive = await this.recovery(name.slice(0, -5));
      if (archive)
        result.push({
          paperId: archive.paperId,
          title: archive.title,
          count: archive.notes.length,
        });
    }
    return result;
  }

  async deleteRecovery(id: string) {
    return this.exclusive(id, async () => {
      await fs.rm(this.recoveryPath(id), { force: true });
    });
  }

  async reconcileDeletedPaper(id: string, incoming: NoteFile[]) {
    return this.exclusive(id, async () => {
      const meta = await this.store.readPaperMeta(id);
      if (!meta?.deletedAt) throw new Error('Paper changed during sync. Sync again.');
      const local = await this.read(id);
      const seen = new Set(meta.deletedNoteRevisions);
      // Legacy tombstones have no boundary. Preserve anything still live.
      const unseen = mergeNoteFiles(local, incoming).notes.filter((n) => !seen.has(n.revision));
      if (unseen.length) {
        const previous = await this.recovery(id);
        const notes = new Map(previous?.notes.map((n) => [n.revision, n]));
        const history = new Map(previous?.history.map((h) => [h.saved.revision, h]));
        for (const n of unseen) notes.set(n.revision, n);
        const recoveredKeys = new Set(unseen.map((n) => n.key));
        for (const h of await this.readHistory(id)) {
          if (recoveredKeys.has(h.saved.key)) history.set(h.saved.revision, h);
        }
        // Finish the private, durable copy before removing either side.
        await atomicWriteJson(
          this.recoveryPath(id),
          {
            paperId: id,
            title: meta.title,
            notes: [...notes.values()],
            history: [...history.values()],
          },
          0o600,
        );
      }
      await this.removeFiles(id);
      return { title: meta.title, count: unseen.length };
    });
  }
}
