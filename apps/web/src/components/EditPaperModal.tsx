import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import {
  sanitizePdfFilename,
  type PaperMeta,
  type ReadStatus,
  type TagCount,
} from '@principia/shared';
import { api, ApiError, type FolderWithCount } from '../api/client';
import { flattenFolderOptions } from './FolderTree';
import { ReadStatusSelect } from './ReadStatusSelect';
import { TagPicker } from './TagPicker';

interface EditPaperModalProps {
  paper: PaperMeta | null;
  folders: FolderWithCount[];
  availableTags: TagCount[];
  onClose: () => void;
  onSaved: (paper: PaperMeta) => void;
}

export function EditPaperModal({
  paper,
  folders,
  availableTags,
  onClose,
  onSaved,
}: EditPaperModalProps) {
  const [title, setTitle] = useState('');
  const [authorsRaw, setAuthorsRaw] = useState('');
  const [publishedDate, setPublishedDate] = useState('');
  const [readStatus, setReadStatus] = useState<ReadStatus>('not_reading');
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!paper) return;
    setTitle(paper.title);
    setAuthorsRaw(paper.authors.join(', '));
    setPublishedDate(paper.publishedDate);
    setReadStatus(paper.readStatus ?? 'not_reading');
    setSelectedFolders(paper.folderIds);
    setSelectedTags(paper.tags);
    setError(null);
  }, [paper]);

  const folderOptions = useMemo(() => flattenFolderOptions(folders), [folders]);

  if (!paper) return null;

  const previewFilename = sanitizePdfFilename(title || paper.title);
  const filenameWillChange = previewFilename !== paper.pdfFilename;

  const toggleFolder = (id: string) => {
    setSelectedFolders((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const updated = await api.updatePaper(paper.id, {
        title: title.trim(),
        authors: authorsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        publishedDate: publishedDate.trim(),
        readStatus,
        folderIds: selectedFolders,
        tags: selectedTags,
      });
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-lg rounded-xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-zinc-900">Edit Paper Info</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-stone-100 hover:text-zinc-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Title</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-zinc-900 outline-none focus:border-blue-500"
            />
            {filenameWillChange && (
              <p className="mt-1 font-mono text-[11px] text-amber-700">
                PDF file will be renamed to: {previewFilename}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Date (Earliest)
              </label>
              <input
                type="date"
                required
                value={publishedDate}
                onChange={(e) => setPublishedDate(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-2.5 py-2 font-mono text-xs text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Read Status</label>
              <ReadStatusSelect value={readStatus} onChange={setReadStatus} size="form" />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              Authors (comma-separated)
            </label>
            <input
              type="text"
              value={authorsRaw}
              onChange={(e) => setAuthorsRaw(e.target.value)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-zinc-900 outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Tags</label>
            <TagPicker
              availableTags={availableTags}
              selectedTags={selectedTags}
              onChange={setSelectedTags}
            />
          </div>

          {folderOptions.length > 0 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Folders</label>
              <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50 p-2">
                {folderOptions.map((f) => (
                  <label
                    key={f.id}
                    className="flex cursor-pointer items-center gap-2 text-xs text-zinc-700"
                    style={{ paddingLeft: `${f.depth * 14}px` }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedFolders.includes(f.id)}
                      onChange={() => toggleFolder(f.id)}
                      className="rounded border-stone-300"
                    />
                    <span className="truncate">{f.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-zinc-600 hover:bg-stone-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
