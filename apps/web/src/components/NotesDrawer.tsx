import { useEffect, useState } from 'react';
import { ArrowLeft, FileText, NotebookPen, Plus, Trash2, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  conflictingNoteKeys,
  decodeNote,
  MAX_NOTE_LENGTH,
  type NoteInput,
  type PaperNote,
} from '@principia/shared';
import { api, ApiError } from '../api/client';

interface NotesDrawerProps {
  paperId: string;
  currentPage: number;
  onJump: (page: number) => void;
  onClose: () => void;
}

type Draft = NoteInput & { revision: string | null };

// Closing Notes to consult Chat or another paper must not discard unsaved text.
// A tab-local draft is never included in a Drive sync.
function readDraft(key: string): Draft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (typeof value?.text !== 'string' || value.text.length > MAX_NOTE_LENGTH) return null;
    if (value.revision !== null && typeof value.revision !== 'string') return null;
    if (value.page !== null && !(Number.isInteger(value.page) && value.page > 0)) return null;
    return value;
  } catch {
    return null;
  }
}

const primary =
  'inline-flex items-center gap-1 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40';
const icon = 'rounded p-1.5 text-zinc-500 hover:bg-stone-100 hover:text-zinc-900';

export function NotesDrawer({ paperId, currentPage, onJump, onClose }: NotesDrawerProps) {
  const draftKey = `principia:note-draft:${paperId}`;
  const [notes, setNotes] = useState<PaperNote[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(() => readDraft(draftKey));
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .listNotes(paperId)
      .then((res) => {
        if (!cancelled) setNotes(res.notes);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [paperId]);

  const conflicts = conflictingNoteKeys(notes ?? []);
  const original = notes?.find((n) => n.revision === draft?.revision);
  const changedElsewhere = stale || Boolean(notes && draft?.revision && !original);
  const dirty = Boolean(
    draft &&
    (draft.text !== (original ? decodeNote(original.note) : '') ||
      (original && draft.page !== original.page)),
  );

  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy]);

  function updateDraft(next: Draft | null) {
    setDraft(next);
    try {
      if (next) sessionStorage.setItem(draftKey, JSON.stringify(next));
      else sessionStorage.removeItem(draftKey);
    } catch {
      setError('Browser draft storage is unavailable. Save before closing Notes.');
    }
  }

  function back() {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    setError('');
    setStale(false);
    updateDraft(null);
    setPreview(false);
  }

  async function submit(remove = false) {
    if (!draft || busy || !notes) return;
    if (remove && !window.confirm('Delete this version? The deletion will sync to other devices.'))
      return;
    setError('');
    setBusy(true);
    try {
      const result =
        remove && draft.revision
          ? await api.deleteNote(paperId, draft.revision)
          : await api.saveNote(paperId, changedElsewhere ? null : draft.revision, {
              text: draft.text,
              page: draft.page,
            });
      setNotes(result.notes);
      setStale(false);
      updateDraft(null);
      setPreview(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STALE_NOTE') {
        setStale(true);
        const latest = await api.listNotes(paperId).catch(() => null);
        if (latest) setNotes(latest.notes);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="flex h-full flex-col text-xs text-zinc-700" aria-label="Paper notes">
      <div className="flex items-center gap-2 border-b border-stone-200 px-3 py-2.5">
        {draft ? (
          <button className={icon} aria-label="All notes" onClick={back} disabled={busy}>
            <ArrowLeft className="h-4 w-4" />
          </button>
        ) : (
          <NotebookPen className="ml-1 h-4 w-4" />
        )}
        <h2 className="flex-1 text-sm font-semibold text-zinc-900">
          {draft
            ? draft.revision
              ? 'Paper note'
              : 'New note'
            : `Notes${notes ? ` (${notes.length})` : ''}`}
        </h2>
        {!draft && notes && (
          <button
            className={primary}
            onClick={() => {
              setDraft({ revision: null, text: '', page: currentPage });
              setPreview(false);
            }}
          >
            <Plus className="h-3.5 w-3.5" /> New note
          </button>
        )}
        {original && !changedElsewhere && (
          <button
            className={icon}
            onClick={() => void submit(true)}
            disabled={busy}
            aria-label="Delete note"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        <button className={icon} onClick={onClose} disabled={busy} aria-label="Close notes">
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <p role="alert" className="bg-red-50 px-4 py-3 text-red-700">
          {error}
        </p>
      )}
      {changedElsewhere && (
        <p role="alert" className="bg-amber-50 px-4 py-3 text-amber-900">
          This version changed elsewhere. Your draft is intact. Save it as a new note or go back to
          review.
        </p>
      )}
      {!notes && !error && <p className="p-4 text-zinc-500">Loading notes…</p>}

      {draft ? (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 px-4 py-2">
            <button
              className="font-medium text-blue-700 hover:underline"
              onClick={() => setPreview(!preview)}
            >
              {preview ? 'Edit' : 'Preview'}
            </button>
            <div className="flex-1" />
            {draft.page !== null && (
              <button
                className="inline-flex items-center gap-1 hover:underline"
                onClick={() => onJump(draft.page!)}
              >
                <FileText className="h-3.5 w-3.5" /> Page {draft.page}
              </button>
            )}
            {!preview && (
              <button
                className="text-zinc-500 hover:underline"
                disabled={busy}
                onClick={() =>
                  updateDraft({ ...draft, page: draft.page === null ? currentPage : null })
                }
              >
                {draft.page === null ? `Link page ${currentPage}` : 'Unlink'}
              </button>
            )}
          </div>
          {preview ? (
            <div className="principia-prose flex-1 overflow-auto p-5 [&>p:first-child]:font-medium">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{
                  img: ({ alt }) => <span>{alt}</span>,
                  a: ({ children, href }) => (
                    <a href={href} target="_blank" rel="noreferrer">
                      {children}
                    </a>
                  ),
                }}
              >
                {draft.text}
              </ReactMarkdown>
            </div>
          ) : (
            <textarea
              autoFocus
              aria-label="Note text"
              className="min-h-0 flex-1 resize-none p-5 text-sm leading-6 text-zinc-900 outline-none placeholder:text-zinc-400"
              placeholder="Use the first line as a title. Markdown and math are supported."
              value={draft.text}
              maxLength={MAX_NOTE_LENGTH}
              disabled={busy}
              onChange={(e) => updateDraft({ ...draft, text: e.target.value })}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  if (dirty && draft.text.trim()) void submit();
                }
              }}
            />
          )}
          {(!preview || dirty) && (
            <div className="flex items-center justify-between gap-2 border-t border-stone-200 px-4 py-3">
              <span className="text-zinc-500">
                {dirty ? 'Unsaved draft in this tab' : 'Markdown · LaTeX'}
              </span>
              <button
                className={primary}
                disabled={busy || !notes || !draft.text.trim() || !dirty}
                onClick={() => void submit()}
              >
                {busy ? 'Saving…' : changedElsewhere ? 'Save as new note' : 'Save note'}
              </button>
            </div>
          )}
        </>
      ) : (
        notes && (
          <div className="flex-1 overflow-y-auto">
            {conflicts.size > 0 && (
              <p className="bg-amber-50 px-4 py-3 leading-5 text-amber-900">
                Both edits have been kept. Compare the marked versions, then delete any you no
                longer need.
              </p>
            )}
            {!notes.length && (
              <div className="mx-auto max-w-xs px-6 py-16 text-center leading-5 text-zinc-500">
                <NotebookPen className="mx-auto mb-3 h-7 w-7 text-stone-400" />
                <p className="mb-1 text-sm font-medium text-zinc-800">No notes for this paper</p>
                Capture a thought or a question and link it to the page you’re reading.
              </div>
            )}
            {[...notes]
              .sort((a, b) => b.dateModified.localeCompare(a.dateModified))
              .map((note) => {
                const text = decodeNote(note.note);
                const [title, ...body] = text.trim().split('\n');
                return (
                  <button
                    key={note.revision}
                    className="block w-full border-b border-stone-100 px-4 py-3 text-left hover:bg-stone-50"
                    onClick={() => {
                      setDraft({ text, page: note.page, revision: note.revision });
                      setPreview(true);
                    }}
                  >
                    <span className="block truncate text-sm font-medium text-zinc-900">
                      {title}
                    </span>
                    <span className="mt-1 line-clamp-2 break-words leading-5 text-zinc-500">
                      {body.join(' ')}
                    </span>
                    <span className="mt-2 flex flex-wrap gap-2 text-[11px] text-zinc-500">
                      {note.page && <span>Page {note.page}</span>}
                      <time>{new Date(note.dateModified).toLocaleString()}</time>
                      {conflicts.has(note.key) && (
                        <strong className="text-amber-700">Conflicting version</strong>
                      )}
                    </span>
                  </button>
                );
              })}
          </div>
        )
      )}
      {!draft && (
        <p className="border-t border-stone-200 px-4 py-3 leading-5 text-zinc-500">
          Saved locally. Use Sync in the library to share notes across your devices.
        </p>
      )}
    </aside>
  );
}
