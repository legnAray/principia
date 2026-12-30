import { lazy, Suspense, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CodeXml,
  Download,
  FileText,
  History,
  NotebookPen,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  conflictingNoteKeys,
  decodeNote,
  MAX_NOTE_LENGTH,
  noteTitle,
  type NoteHistoryEntry,
} from '@principia/shared';
import { api } from '../api/client';
import { asDraft, type PaperNotesModel } from './usePaperNotes';
import { NoteReview } from './NoteReview';

const NoteEditor = lazy(() => import('./NoteEditor'));

interface NotesDrawerProps {
  paperId: string;
  model: PaperNotesModel;
  currentPage: number;
  onJump: (page: number) => void;
}

const primary =
  'inline-flex items-center gap-1 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40';
const icon =
  'rounded p-1.5 text-zinc-500 hover:bg-stone-100 hover:text-zinc-900 disabled:opacity-35';

function downloadMarkdown(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download =
    (noteTitle(text)
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .slice(0, 70) || 'Note') + '.md';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NotesDrawer({ paperId, model, currentPage, onJump }: NotesDrawerProps) {
  const {
    notes,
    draft,
    dirty,
    stale,
    error,
    blocked,
    saving,
    canSave,
    tooLong,
    persist,
    edit,
    open,
    setSelection,
  } = model;
  const [sourceMode, setSourceMode] = useState(false);
  const [history, setHistory] = useState<NoteHistoryEntry[] | null>(null);
  const conflicts = conflictingNoteKeys(notes ?? []);
  const busy = blocked || saving;
  const original = notes?.find((n) => n.revision === draft?.revision);
  useEffect(() => {
    setSourceMode(false);
    setHistory(null);
  }, [model.editorKey]);

  async function clearHistory() {
    if (
      !window.confirm(
        'Permanently clear local history for all notes on this paper? Saved notes are unchanged.',
      )
    )
      return;
    try {
      await api.clearNoteHistory(paperId);
      setHistory([]);
    } catch (err) {
      model.setError((err as Error).message);
    }
  }

  async function showHistory() {
    try {
      const { history } = await api.noteHistory(paperId);
      setHistory(original ? history.filter((h) => h.saved.key === original.key) : history);
    } catch (err) {
      model.setError((err as Error).message);
    }
  }

  return (
    <aside className="flex h-full min-w-0 flex-col text-xs text-zinc-700" aria-label="Paper notes">
      <div className="flex flex-wrap items-center gap-1 border-b border-stone-200 px-2 py-2">
        {history || draft ? (
          <button
            className={icon}
            aria-label={history ? 'Close history' : 'All notes'}
            onClick={() => (history ? setHistory(null) : void model.back())}
            disabled={busy}
          >
            <ArrowLeft size={16} />
          </button>
        ) : (
          <NotebookPen className="mx-1.5 h-4 w-4" />
        )}
        <h2 className="mr-auto truncate text-sm font-semibold text-zinc-900">
          {history
            ? 'Note history'
            : draft
              ? draft.revision
                ? 'Paper note'
                : 'New note'
              : 'Notes' + (notes ? ' (' + notes.length + ')' : '')}
        </h2>
        {!history && !draft && notes && (
          <button
            className={primary}
            disabled={busy}
            onClick={() => open({ revision: null, text: '', page: currentPage })}
          >
            <Plus size={14} /> New note
          </button>
        )}
        {!history && draft && (
          <>
            <button
              className={icon + ' inline-flex items-center gap-1'}
              onClick={() => {
                setSelection('');
                setSourceMode(!sourceMode);
              }}
              disabled={blocked}
            >
              {sourceMode ? <NotebookPen size={15} /> : <CodeXml size={15} />}
              {sourceMode ? 'Rich text' : 'Markdown'}
            </button>
            <button
              className={icon}
              title="Export Markdown"
              aria-label="Export Markdown"
              disabled={!draft.text.trim()}
              onClick={() => downloadMarkdown(draft.text)}
            >
              <Download size={15} />
            </button>
          </>
        )}
        {!history && (!draft || original) && (
          <button
            className={icon}
            title="Note history"
            aria-label="Note history"
            onClick={() => void showHistory()}
            disabled={busy}
          >
            <History size={16} />
          </button>
        )}
        {!history && original && (
          <button
            className={icon}
            title="Delete note"
            aria-label="Delete note"
            disabled={busy || dirty}
            onClick={() =>
              void model.propose(
                { action: 'delete', revision: original.revision },
                'Delete this note?',
              )
            }
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="flex items-start gap-2 bg-red-50 px-4 py-3 text-red-700">
          <span className="flex-1">{error}</span>
          {!notes && (
            <button
              onClick={() => {
                model.setError('');
                void model.refresh();
              }}
              className="underline"
            >
              Retry
            </button>
          )}
          <button aria-label="Dismiss error" onClick={() => model.setError('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {stale && (
        <p role="alert" className="bg-amber-50 px-4 py-3 text-amber-900">
          This version changed elsewhere. Your draft is intact. Save it as a new note or go back to
          review.
        </p>
      )}
      {!notes && !error && <p className="p-4 text-zinc-500">Loading notes…</p>}
      {history ? (
        <div className="flex-1 overflow-auto">
          <p className="border-b border-stone-200 bg-stone-50 px-4 py-3 leading-5 text-zinc-500">
            Previous versions on this device. Review a version before restoring it.
          </p>
          {!draft && history.length > 0 && (
            <button
              onClick={() => void clearHistory()}
              className="mx-4 my-2 text-xs text-red-700 hover:underline"
            >
              Clear local history for this paper
            </button>
          )}
          {!history.length && (
            <p className="p-6 text-center text-zinc-500">No previous versions yet</p>
          )}
          {history.map(({ saved, reason, archivedAt }) => {
            const text = decodeNote(saved.note);
            const active = notes?.filter((n) => n.key === saved.key) ?? [];
            const target =
              original?.key === saved.key ? original : active.length === 1 ? active[0] : null;
            return (
              <article key={saved.revision} className="border-b border-stone-200 px-4 py-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                  <span>
                    {reason === 'delete' ? 'Deleted' : reason === 'sync' ? 'Before sync' : 'Edited'}
                  </span>
                  <time>{new Date(archivedAt).toLocaleString()}</time>
                  {saved.page && <span>Page {saved.page}</span>}
                </div>
                <p className="truncate text-sm font-medium text-zinc-900">{noteTitle(text)}</p>
                <p className="mt-1 line-clamp-3 break-words leading-5 text-zinc-500">
                  {text.trim().split('\n').slice(1).join(' ')}
                </p>
                <div className="mt-3 flex flex-wrap gap-3 font-medium text-blue-700">
                  {target && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void model.propose(
                          { action: 'replace', revision: target.revision, text, page: saved.page },
                          'Restore earlier version',
                        )
                      }
                    >
                      Compare &amp; restore
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      void model.propose(
                        { action: 'create', text, page: saved.page },
                        'Restore as a new note',
                      )
                    }
                  >
                    Restore as copy
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : draft ? (
        <div
          className="flex min-h-0 flex-1 flex-col"
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              if (!e.nativeEvent.isComposing && !stale && !blocked) void persist();
            }
          }}
        >
          {sourceMode ? (
            <textarea
              autoFocus
              aria-label="Markdown source"
              className="min-h-0 flex-1 resize-none p-5 font-mono text-sm leading-6 text-zinc-900 outline-none"
              value={draft.text}
              disabled={blocked}
              onChange={(e) => edit({ ...draft, text: e.target.value })}
              onSelect={(e) => {
                const el = e.currentTarget;
                setSelection(el.value.slice(el.selectionStart, el.selectionEnd));
              }}
            />
          ) : (
            <Suspense fallback={<p className="flex-1 p-4 text-zinc-500">Loading editor…</p>}>
              <NoteEditor
                key={model.editorKey}
                text={draft.text}
                disabled={blocked}
                onChange={(text) => edit({ ...draft, text })}
                onJump={onJump}
                onSelection={setSelection}
              />
            </Suspense>
          )}
          {tooLong && (
            <p role="alert" className="px-4 py-2 text-red-700">
              Shorten the note by {draft.text.length - MAX_NOTE_LENGTH} characters to save.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-stone-200 px-3 py-2.5">
            {draft.page !== null && (
              <button
                className="inline-flex items-center gap-1 hover:underline"
                onClick={() => onJump(draft.page!)}
              >
                <FileText size={14} /> Page {draft.page}
              </button>
            )}
            <button
              className="text-zinc-500 hover:underline"
              disabled={blocked}
              onClick={() => edit({ ...draft, page: draft.page === null ? currentPage : null })}
            >
              {draft.page === null ? 'Link page ' + currentPage : 'Unlink'}
            </button>
            <span className="ml-auto inline-flex items-center gap-1 text-zinc-500" role="status">
              {saving ? (
                'Saving…'
              ) : dirty ? (
                'Unsaved draft'
              ) : draft.revision ? (
                <>
                  <Check size={13} /> Saved
                </>
              ) : (
                'Autosave on'
              )}
            </span>
            <button
              className={primary}
              disabled={busy || !canSave}
              onClick={() => void persist(stale)}
            >
              {stale ? 'Save as new note' : 'Save note'}
            </button>
          </div>
        </div>
      ) : (
        notes && (
          <>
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
                  Write a note, select text in the PDF, or add an answer from Chat.
                </div>
              )}
              {[...notes]
                .sort((a, b) => b.dateModified.localeCompare(a.dateModified))
                .map((note) => {
                  const text = decodeNote(note.note);
                  return (
                    <button
                      key={note.revision}
                      disabled={busy}
                      className="block w-full border-b border-stone-100 px-4 py-3 text-left hover:bg-stone-50"
                      onClick={() => open(asDraft(note))}
                    >
                      <span className="block truncate text-sm font-medium text-zinc-900">
                        {noteTitle(text)}
                      </span>
                      <span className="mt-1 line-clamp-2 break-words leading-5 text-zinc-500">
                        {text.trim().split('\n').slice(1).join(' ')}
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
            <p className="border-t border-stone-200 px-4 py-3 leading-5 text-zinc-500">
              Notes save locally. Use Sync in the library to share them across devices.
            </p>
          </>
        )
      )}
      {model.review && <NoteReview model={model} />}
    </aside>
  );
}
