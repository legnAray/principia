import { useEffect, useMemo, useState } from 'react';
import { FolderInput, Upload, X } from 'lucide-react';
import type { PaperMeta, ReadStatus, TagCount } from '@principia/shared';
import { api, ApiError, type FolderWithCount } from '../api/client';
import { flattenFolderOptions } from './FolderTree';
import { ReadStatusSelect } from './ReadStatusSelect';
import { TagPicker } from './TagPicker';

interface LocalImportModalProps {
  open: boolean;
  folders: FolderWithCount[];
  availableTags: TagCount[];
  defaultFolderId?: string;
  onClose: () => void;
  onImported: (paper: PaperMeta) => void;
}

function guessTitleFromPath(filePathOrName: string): string {
  const base = filePathOrName.split(/[/\\]/).pop() ?? '';
  return base.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
}

export function LocalImportModal({
  open,
  folders,
  availableTags,
  defaultFolderId,
  onClose,
  onImported,
}: LocalImportModalProps) {
  const [mode, setMode] = useState<'path' | 'upload'>('path');
  const [sourcePath, setSourcePath] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [authorsRaw, setAuthorsRaw] = useState('');
  const [publishedDate, setPublishedDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [readStatus, setReadStatus] = useState<ReadStatus>('not_reading');
  const [selectedFolders, setSelectedFolders] = useState<string[]>(() =>
    defaultFolderId && defaultFolderId !== 'all' && defaultFolderId !== 'unfiled'
      ? [defaultFolderId]
      : [],
  );
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSourcePath('');
    setSelectedFile(null);
    setTitle('');
    setAuthorsRaw('');
    setPublishedDate(new Date().toISOString().slice(0, 10));
    setReadStatus('not_reading');
    setSelectedFolders(
      defaultFolderId && defaultFolderId !== 'all' && defaultFolderId !== 'unfiled'
        ? [defaultFolderId]
        : [],
    );
    setSelectedTags([]);
    setError(null);
  }, [open, defaultFolderId]);

  const folderOptions = useMemo(() => flattenFolderOptions(folders), [folders]);

  if (!open) return null;

  const toggleFolder = (id: string) => {
    setSelectedFolders((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    const authors = authorsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      let paper: PaperMeta;
      if (mode === 'path') {
        if (!sourcePath.trim()) {
          throw new Error('Please enter a local PDF file path.');
        }
        paper = await api.importLocalByPath({
          sourcePath: sourcePath.trim(),
          title: title.trim(),
          authors,
          publishedDate: publishedDate.trim(),
          folderIds: selectedFolders,
          tags: selectedTags,
          readStatus,
        });
      } else {
        if (!selectedFile) {
          throw new Error('Please choose a PDF file to upload.');
        }
        const fd = new FormData();
        fd.append('title', title.trim());
        fd.append('authors', JSON.stringify(authors));
        fd.append('publishedDate', publishedDate.trim());
        fd.append('folderIds', JSON.stringify(selectedFolders));
        fd.append('tags', JSON.stringify(selectedTags));
        fd.append('readStatus', readStatus);
        fd.append('file', selectedFile);
        paper = await api.importLocalByFile(fd);
      }
      onImported(paper);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-lg rounded-xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-zinc-900">Import Local PDF</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-stone-100 hover:text-zinc-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Source mode toggle */}
          <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-stone-100 p-1">
            <button
              type="button"
              onClick={() => setMode('path')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                mode === 'path'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              <FolderInput className="h-3.5 w-3.5" />
              Copy from Local Path
            </button>
            <button
              type="button"
              onClick={() => setMode('upload')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                mode === 'upload'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              Choose PDF File
            </button>
          </div>

          {mode === 'path' ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Local PDF Path (copied into library)
              </label>
              <input
                type="text"
                required
                placeholder="~/Downloads/paper.pdf or /path/to/paper.pdf"
                value={sourcePath}
                onChange={(e) => {
                  const val = e.target.value;
                  setSourcePath(val);
                  if (!title && val.toLowerCase().endsWith('.pdf')) {
                    setTitle(guessTitleFromPath(val));
                  }
                }}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 font-mono text-xs text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Select PDF File
              </label>
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  setSelectedFile(file);
                  if (file && !title) {
                    setTitle(guessTitleFromPath(file.name));
                  }
                }}
                className="block w-full cursor-pointer rounded-lg border border-stone-300 bg-stone-50 px-3 py-2 text-xs text-zinc-700 file:mr-3 file:rounded file:border-0 file:bg-zinc-900 file:px-3 file:py-1 file:text-xs file:font-medium file:text-white"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              Paper Title <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="Attention Is All You Need"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-zinc-900 outline-none focus:border-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Date <span className="text-red-500">*</span>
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
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Read Status
              </label>
              <ReadStatusSelect value={readStatus} onChange={setReadStatus} size="form" />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              Authors (comma-separated)
            </label>
            <input
              type="text"
              placeholder="Ashish Vaswani, Noam Shazeer"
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
              <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50 p-2">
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
              disabled={submitting}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {submitting ? 'Importing...' : 'Import Paper'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
