import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  FileText,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { PaperMeta, ReadStatus } from '@principia/shared';
import { ReadStatusSelect } from './ReadStatusSelect';

export type SortKey = 'publishedDate' | 'createdAt' | 'title';

interface PaperTableProps {
  papers: PaperMeta[];
  loading: boolean;
  sort: SortKey;
  order: 'asc' | 'desc';
  onChangeSort: (sort: SortKey) => void;
  onEditPaper: (paper: PaperMeta) => void;
  onDeletePaper: (paper: PaperMeta) => void;
  onTagClick: (tag: string) => void;
  onStatusChange: (paper: PaperMeta, readStatus: ReadStatus) => void;
}

function formatAuthors(authors: string[]): string {
  if (authors.length === 0) return '—';
  if (authors.length === 1) return authors[0];
  if (authors.length === 2) return `${authors[0]}, ${authors[1]}`;
  return `${authors[0]} et al.`;
}

export function PaperTable({
  papers,
  loading,
  sort,
  order,
  onChangeSort,
  onEditPaper,
  onDeletePaper,
  onTagClick,
  onStatusChange,
}: PaperTableProps) {
  const renderSortIcon = (key: SortKey) => {
    if (sort !== key) return null;
    return order === 'asc' ? (
      <ArrowUp className="inline h-3.5 w-3.5 text-zinc-700" />
    ) : (
      <ArrowDown className="inline h-3.5 w-3.5 text-zinc-700" />
    );
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24 text-sm text-zinc-400">
        Loading library...
      </div>
    );
  }

  if (papers.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center py-24 text-center">
        <div className="mb-3 rounded-full bg-stone-100 p-3 text-zinc-400">
          <BookOpen className="h-6 w-6" />
        </div>
        <p className="text-sm font-medium text-zinc-700">No papers found</p>
        <p className="mt-1 max-w-sm text-xs text-zinc-400">
          Import a local PDF using the button above, or click the Principia browser extension on any arXiv page.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      <table className="w-full border-collapse text-left">
        <thead className="sticky top-0 z-10 border-b border-stone-200 bg-stone-50/95 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase backdrop-blur">
          <tr>
            <th className="py-2.5 pr-4 pl-6">
              <button
                type="button"
                onClick={() => onChangeSort('title')}
                className="inline-flex items-center gap-1 hover:text-zinc-900"
              >
                Title {renderSortIcon('title')}
              </button>
            </th>
            <th className="w-48 px-3 py-2.5">Authors</th>
            <th className="w-28 px-3 py-2.5">
              <button
                type="button"
                onClick={() => onChangeSort('publishedDate')}
                className="inline-flex items-center gap-1 hover:text-zinc-900"
              >
                Date {renderSortIcon('publishedDate')}
              </button>
            </th>
            <th className="w-32 px-3 py-2.5">Status</th>
            <th className="w-44 px-3 py-2.5">Tags</th>
            <th className="w-20 px-3 py-2.5">Source</th>
            <th className="w-20 py-2.5 pr-6 pl-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100 bg-white text-sm">
          {papers.map((paper) => (
            <tr
              key={paper.id}
              className="group transition-colors hover:bg-stone-50/90"
            >
              <td className="py-3 pr-4 pl-6">
                <Link
                  to={`/papers/${paper.id}`}
                  className="flex items-start gap-2.5 text-zinc-900 hover:text-blue-600"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400 group-hover:text-blue-500" />
                  <div className="min-w-0">
                    <div className="font-medium leading-snug">{paper.title}</div>
                    {paper.arxivId && (
                      <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                        arXiv:{paper.arxivId}
                      </div>
                    )}
                  </div>
                </Link>
              </td>
              <td
                className="px-3 py-3 text-xs text-zinc-600"
                title={paper.authors.join(', ')}
              >
                <span className="line-clamp-2">{formatAuthors(paper.authors)}</span>
              </td>
              <td className="px-3 py-3 font-mono text-xs text-zinc-500 tabular-nums">
                {paper.publishedDate}
              </td>
              <td className="px-3 py-3">
                <ReadStatusSelect
                  value={paper.readStatus ?? 'not_reading'}
                  onChange={(next) => onStatusChange(paper, next)}
                />
              </td>
              <td className="px-3 py-3">
                <div className="flex flex-wrap gap-1">
                  {paper.tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => onTagClick(tag)}
                      className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-blue-50 hover:text-blue-700"
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </td>
              <td className="px-3 py-3">
                {paper.source === 'arxiv' ? (
                  <span className="inline-flex rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200/70">
                    arXiv
                  </span>
                ) : (
                  <span className="inline-flex rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 ring-1 ring-stone-200">
                    Local
                  </span>
                )}
              </td>
              <td className="py-3 pr-6 pl-2 text-right">
                <div className="inline-flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    title="Edit metadata"
                    onClick={() => onEditPaper(paper)}
                    className="rounded p-1.5 text-zinc-500 hover:bg-stone-200 hover:text-zinc-900"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete paper"
                    onClick={() => onDeletePaper(paper)}
                    className="rounded p-1.5 text-zinc-500 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
