import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { NotebookPen, Search, X } from 'lucide-react';
import { api } from '../api/client';

export function SearchNotes() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.searchNotes>> | null>(null);
  const [error, setError] = useState('');
  const [recovered, setRecovered] = useState<
    Awaited<ReturnType<typeof api.recoveredNotes>>['papers']
  >([]);
  const [recoveryError, setRecoveryError] = useState(false);
  const q = query.trim();
  useEffect(() => {
    setResult(null);
    setError('');
    if (!q) return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      api
        .searchNotes(q)
        .then((data) => {
          if (!cancelled) setResult(data);
        })
        .catch((err: Error) => {
          if (!cancelled) setError(err.message);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [q]);
  return (
    <>
      <button
        type="button"
        title="Search all notes"
        aria-label="Search notes"
        className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
        onClick={() => {
          dialog.current?.showModal();
          input.current?.focus();
          setRecoveryError(false);
          void api
            .recoveredNotes()
            .then((res) => setRecovered(res.papers))
            .catch(() => setRecoveryError(true));
        }}
      >
        <NotebookPen size={14} />
        <span className="hidden md:inline">Search notes</span>
      </button>
      <dialog
        ref={dialog}
        aria-label="Search all notes"
        className="m-auto w-[min(38rem,94vw)] overflow-hidden rounded-xl border border-stone-200 bg-white text-sm shadow-xl backdrop:bg-zinc-950/25"
        onClose={() => setQuery('')}
      >
        <div className="flex items-center gap-3 border-b border-stone-200 px-4 py-3">
          <Search className="text-zinc-400" size={17} />
          <input
            ref={input}
            aria-label="Search note text"
            maxLength={256}
            type="search"
            placeholder="Search notes across all papers…"
            className="min-w-0 flex-1 outline-none"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button aria-label="Close note search" onClick={() => dialog.current?.close()}>
            <X size={16} />
          </button>
        </div>
        <div className="max-h-[60vh] overflow-auto">
          <p role="status" className="bg-stone-50 px-4 py-2.5 text-xs text-zinc-500">
            {error ||
              (!q
                ? 'Find a heading, passage or formula in saved notes.'
                : !result
                  ? 'Searching…'
                  : result.truncated
                    ? 'First 100 matches. Narrow your search to see more.'
                    : result.hits.length
                      ? result.hits.length + (result.hits.length === 1 ? ' result' : ' results')
                      : 'No matching notes')}
            {result?.skipped ? ' · Could not read notes for ' + result.skipped + ' paper(s).' : ''}
          </p>
          {!q && recoveryError && (
            <p className="px-4 py-2 text-red-700">Could not load recovered notes.</p>
          )}
          {!q && recovered.length > 0 && (
            <section className="border-t border-stone-100 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <h3 className="font-semibold">Recovered from deleted papers · This device only</h3>
              {recovered.map(({ paperId, title, count }) => (
                <div key={paperId} className="mt-2 flex items-center justify-between gap-2">
                  <a
                    href={`/api/papers/${encodeURIComponent(paperId)}/notes/recovery`}
                    className="min-w-0 flex-1 truncate underline"
                    download
                  >
                    Download Markdown · {title} ({count})
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Remove local recovered notes for "${title}"? Make sure you downloaded the Markdown first.`,
                        )
                      ) {
                        return;
                      }
                      void api
                        .deleteRecoveredNotes(paperId)
                        .then(() =>
                          setRecovered((prev) => prev.filter((item) => item.paperId !== paperId)),
                        )
                        .catch(() => setRecoveryError(true));
                    }}
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-amber-800 hover:bg-amber-200/70"
                    title="Dismiss recovered notes"
                  >
                    Dismiss
                  </button>
                </div>
              ))}
            </section>
          )}
          {result?.hits.map((hit) => {
            const start = hit.excerpt.toLowerCase().indexOf(q.toLowerCase());
            return (
              <Link
                key={hit.paperId + hit.revision}
                to={
                  '/papers/' +
                  encodeURIComponent(hit.paperId) +
                  '?notes=1&note=' +
                  encodeURIComponent(hit.revision) +
                  '&noteKey=' +
                  encodeURIComponent(hit.key)
                }
                className="block border-t border-stone-100 px-4 py-3 hover:bg-blue-50"
              >
                <p className="truncate text-xs text-zinc-500">
                  {hit.page && 'P. ' + hit.page + ' · '}
                  {hit.paperTitle}
                </p>
                <h3 className="my-1 truncate font-medium text-zinc-900">{hit.title}</h3>
                <p className="line-clamp-2 break-words text-xs leading-5 text-zinc-600">
                  {start < 0 ? (
                    hit.excerpt
                  ) : (
                    <>
                      {hit.excerpt.slice(0, start)}
                      <mark className="bg-amber-100">
                        {hit.excerpt.slice(start, start + q.length)}
                      </mark>
                      {hit.excerpt.slice(start + q.length)}
                    </>
                  )}
                </p>
              </Link>
            );
          })}
        </div>
      </dialog>
    </>
  );
}
