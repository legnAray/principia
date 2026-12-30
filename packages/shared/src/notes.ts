import { z } from 'zod';

export const MAX_NOTE_LENGTH = 100_000;

// Store a small, reversible subset of Zotero-style child note HTML. The reader
// edits text and never inserts HTML from disk or Drive into the document.
const prefix = '<div data-schema-version="9"><p>';
const suffix = '</p></div>';

export function encodeNote(text: string): string {
  return (
    prefix +
    text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replace(/\r\n?/g, '\n')
      .replaceAll('\n', '</p><p>') +
    suffix
  );
}

export function decodeNote(html: string): string {
  return html
    .slice(prefix.length, -suffix.length)
    .replaceAll('</p><p>', '\n')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

export const NoteInputSchema = z
  .object({
    text: z
      .string()
      .max(MAX_NOTE_LENGTH)
      .refine((s) => Boolean(s.trim()), 'Write a note first.'),
    page: z.number().int().positive().nullable().default(null),
  })
  .strict();
export type NoteInput = z.infer<typeof NoteInputSchema>;

export const PaperNoteSchema = z
  .object({
    itemType: z.literal('note'),
    key: z.string().ulid(),
    parentItem: z.string().min(1),
    note: z
      .string()
      .max(8 * MAX_NOTE_LENGTH)
      .refine((html) => {
        const text = decodeNote(html);
        return text.length <= MAX_NOTE_LENGTH && Boolean(text.trim()) && encodeNote(text) === html;
      }, 'Invalid note body'),
    page: NoteInputSchema.shape.page,
    dateAdded: z.string().datetime(),
    dateModified: z.string().datetime(),
    revision: z.string().ulid(),
  })
  .strict();
export type PaperNote = z.infer<typeof PaperNoteSchema>;

export function conflictingNoteKeys(notes: PaperNote[]): Set<string> {
  const seen = new Set<string>();
  const conflicts = new Set<string>();
  for (const { key } of notes) {
    if (seen.has(key)) conflicts.add(key);
    seen.add(key);
  }
  return conflicts;
}

export const NoteProposalSchema = z
  .object({
    id: z.string().ulid().optional(),
    action: z.enum(['create', 'append', 'replace', 'delete']),
    revision: z.string().ulid().optional(),
    text: z.string().max(MAX_NOTE_LENGTH).optional(),
    page: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === 'create' ? value.revision : !value.revision)
      ctx.addIssue({ code: 'custom', message: 'Use a revision only for an existing note.' });
    if (value.action === 'delete' ? value.text !== undefined : !value.text?.trim())
      ctx.addIssue({
        code: 'custom',
        message: 'Provide Markdown for create, append or replace only.',
      });
  });
export type NoteProposal = z.infer<typeof NoteProposalSchema>;

export const NoteHistoryEntrySchema = z.object({
  saved: PaperNoteSchema,
  archivedAt: z.string().datetime(),
  reason: z.enum(['edit', 'delete', 'sync']),
});
export type NoteHistoryEntry = z.infer<typeof NoteHistoryEntrySchema>;
export interface NoteSearchHit {
  paperId: string;
  paperTitle: string;
  key: string;
  revision: string;
  title: string;
  excerpt: string;
  page: number | null;
}

export function noteTitle(text: string) {
  return (
    text
      .trim()
      .split('\n', 1)[0]
      .replace(/^#{1,6}\s+/, '')
      .slice(0, 150) || 'Untitled note'
  );
}
