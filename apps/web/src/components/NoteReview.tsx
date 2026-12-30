import { useEffect, useMemo, useRef } from 'react';
import { diffLines } from 'diff';
import { noteTitle } from '@principia/shared';
import type { PaperNotesModel } from './usePaperNotes';

export function NoteReview({ model }: { model: PaperNotesModel }) {
  const { review, blocked, cancelReview, applyReview } = model;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('[data-change]')?.scrollIntoView({ block: 'center' });
    return () => el.close();
  }, []);
  const { before, after, label } = review!;
  const oldText = before?.text ?? '';
  const newText = after?.text ?? '';
  const changes = useMemo(
    () =>
      diffLines(oldText, newText, {
        ignoreNewlineAtEof: true,
        maxEditLength: 1000,
        timeout: 100,
      }) ?? [
        { removed: true, added: false, value: oldText },
        { removed: false, added: true, value: newText },
      ],
    [oldText, newText],
  );
  const same = before && after && oldText === newText && before.page === after.page;
  return (
    <dialog
      ref={dialog}
      aria-label="Review note changes"
      className="m-auto w-[min(42rem,93vw)] overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xl backdrop:bg-zinc-950/25"
      onCancel={(e) => {
        e.preventDefault();
        if (!blocked) cancelReview();
      }}
    >
      <div className="border-b border-stone-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-zinc-900">{label}</h2>
        <p className="mt-1 truncate text-xs text-zinc-500">
          {noteTitle(oldText || newText)}
          {before && ' · ' + (before.page ? 'Page ' + before.page : 'Unlinked')}
          {after &&
            before?.page !== after.page &&
            ' → ' + (after.page ? 'Page ' + after.page : 'Unlinked')}
        </p>
      </div>
      <div className="max-h-[55vh] overflow-auto py-3 font-mono text-[13px] leading-6">
        {changes.map((part, index) => (
          <div
            key={index}
            data-change={part.added || part.removed ? '' : undefined}
            className={
              'flex gap-3 px-5 ' +
              (part.added
                ? 'bg-emerald-50 text-emerald-900'
                : part.removed
                  ? 'bg-red-50 text-red-800'
                  : 'text-zinc-500')
            }
          >
            <span aria-hidden className="select-none">
              {part.added ? '+' : part.removed ? '−' : ' '}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-words">{part.value}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-stone-200 px-5 py-3 text-xs">
        <span className="mr-auto text-zinc-500">
          {same
            ? 'No changes'
            : after
              ? 'Review before saving locally'
              : 'Deletion syncs. A local history copy remains.'}
        </span>
        <button
          onClick={cancelReview}
          disabled={blocked}
          className="rounded-md px-2 py-1.5 hover:bg-stone-100"
        >
          Cancel
        </button>
        <button
          onClick={() => void applyReview()}
          disabled={blocked || Boolean(same)}
          className={
            'rounded-md px-3 py-2 font-medium text-white disabled:opacity-40 ' +
            (after ? 'bg-zinc-900' : 'bg-red-700')
          }
        >
          {blocked ? 'Saving…' : !after ? 'Delete note' : before ? 'Apply changes' : 'Create note'}
        </button>
      </div>
    </dialog>
  );
}
