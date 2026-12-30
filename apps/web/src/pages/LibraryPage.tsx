import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookMarked,
  Cloud,
  Inbox,
  Library,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { PaperMeta, ReadStatus, SyncReport, TagCount } from '@principia/shared';
import { api, ApiError, type FolderWithCount } from '../api/client';
import { SearchNotes } from '../components/SearchNotes';
import { FolderTree } from '../components/FolderTree';
import { TagSidebar } from '../components/TagSidebar';
import { PaperTable, type SortKey } from '../components/PaperTable';
import { LocalImportModal } from '../components/LocalImportModal';
import { EditPaperModal } from '../components/EditPaperModal';
import { SyncButtonModal } from '../components/SyncButtonModal';
import { READ_STATUS_OPTIONS } from '../components/ReadStatusSelect';

export function LibraryPage() {
  const [papers, setPapers] = useState<PaperMeta[]>([]);
  const [counts, setCounts] = useState<{
    total: number;
    unfiled: number;
    byReadStatus: Record<ReadStatus, number>;
  }>({
    total: 0,
    unfiled: 0,
    byReadStatus: { not_reading: 0, to_read: 0, in_progress: 0, read: 0 },
  });
  const [folders, setFolders] = useState<FolderWithCount[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters & sorting
  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedReadStatus, setSelectedReadStatus] = useState<ReadStatus | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('publishedDate');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');

  // Modals
  const [importOpen, setImportOpen] = useState(false);
  const [editingPaper, setEditingPaper] = useState<PaperMeta | null>(null);

  // Sync status & popover
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    report?: SyncReport;
    error?: string;
    needsSetup?: boolean;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 160);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadLibrary = useCallback(async () => {
    try {
      const [papersRes, foldersRes, tagsRes] = await Promise.all([
        api.listPapers({
          folderId: selectedFolderId,
          includeSubfolders: true,
          tag: selectedTag ?? undefined,
          readStatus: selectedReadStatus ?? undefined,
          q: debouncedQuery || undefined,
          sort,
          order,
        }),
        api.listFolders(),
        api.listTags(),
      ]);
      setPapers(papersRes.papers);
      setCounts(papersRes.counts);
      setFolders(foldersRes.folders);
      setTags(tagsRes.tags);
    } catch (err) {
      console.error('[LibraryPage] Failed loading library:', err);
    } finally {
      setLoading(false);
    }
  }, [selectedFolderId, selectedTag, selectedReadStatus, debouncedQuery, sort, order]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const handleSortChange = (key: SortKey) => {
    if (sort === key) {
      setOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSort(key);
      setOrder(key === 'title' ? 'asc' : 'desc');
    }
  };

  const handleCreateFolder = async (name: string, parentId: string | null) => {
    await api.createFolder(name, parentId);
    await loadLibrary();
  };

  const handleRenameFolder = async (folderId: string, newName: string) => {
    await api.updateFolder(folderId, { name: newName });
    await loadLibrary();
  };

  const handleDeleteFolder = async (folderId: string, name: string) => {
    const ok = window.confirm(
      `Delete folder "${name}" and any subfolders?\n\nPapers inside will NOT be deleted—they will remain in All Papers.`,
    );
    if (!ok) return;
    await api.deleteFolder(folderId);
    if (selectedFolderId === folderId) {
      setSelectedFolderId('all');
    }
    await loadLibrary();
  };

  const handleDeletePaper = async (paper: PaperMeta) => {
    const ok = window.confirm(`Delete "${paper.title}" and its saved notes from your library?`);
    if (!ok) return;
    await api.deletePaper(paper.id);
    await loadLibrary();
  };

  const handleStatusChange = async (paper: PaperMeta, readStatus: ReadStatus) => {
    setPapers((prev) => prev.map((p) => (p.id === paper.id ? { ...p, readStatus } : p)));
    try {
      await api.updatePaper(paper.id, { readStatus });
      await loadLibrary();
    } catch (err) {
      console.error('[LibraryPage] Failed updating readStatus:', err);
      await loadLibrary();
    }
  };

  const handleRunSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncNotice(null);
    try {
      const report = await api.runSync();
      setSyncNotice({ report });
      await loadLibrary();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 401 || err.status === 404)) {
        setSyncNotice({
          error: err.message,
          needsSetup: err.code === 'DRIVE_NOT_CONNECTED' || err.status === 404,
        });
      } else {
        setSyncNotice({ error: (err as Error).message });
      }
    } finally {
      setSyncing(false);
    }
  };

  const activeFolderName =
    selectedFolderId === 'all'
      ? 'All Papers'
      : selectedFolderId === 'unfiled'
        ? 'Unfiled'
        : folders.find((f) => f.id === selectedFolderId)?.name ?? 'Folder';

  return (
    <div className="flex h-screen flex-col bg-stone-50">
      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-stone-200 bg-white px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white">
            <BookMarked className="h-4 w-4" />
          </div>
          <span className="text-base font-semibold tracking-tight text-zinc-900">Principia</span>
        </div>

        {/* Global Search */}
        <div className="relative flex max-w-md flex-1 items-center">
          <Search className="pointer-events-none absolute left-3 h-4 w-4 text-zinc-400" />
          <input
            type="text"
            placeholder="Search titles, authors, tags, arXiv ID..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-lg border border-stone-200 bg-stone-50 py-1.5 pr-8 pl-9 text-sm text-zinc-900 outline-none transition-colors placeholder:text-zinc-400 focus:border-blue-500 focus:bg-white"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 rounded p-0.5 text-zinc-400 hover:text-zinc-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2">
          <SearchNotes />
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Local PDF
          </button>

          <button
            type="button"
            onClick={handleRunSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-stone-50 disabled:opacity-50"
          >
            <Cloud className={`h-3.5 w-3.5 ${syncing ? 'animate-pulse text-blue-600' : 'text-zinc-500'}`} />
            {syncing ? 'Syncing...' : 'Sync'}
          </button>

          <Link
            to="/settings"
            title="Settings"
            className="rounded-lg border border-stone-200 bg-white p-1.5 text-zinc-600 transition-colors hover:bg-stone-50 hover:text-zinc-900"
          >
            <Settings className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {/* Sync Notice Banner */}
      {syncNotice && (
        <div
          className={`flex items-center justify-between border-b px-5 py-2 text-xs ${
            syncNotice.error || (syncNotice.report && !syncNotice.report.consistent)
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            {syncNotice.report ? (
              <span>
                <strong>
                  {syncNotice.report.consistent ? 'Sync complete' : 'Sync finished with warnings'}:
                </strong>{' '}
                Uploaded {syncNotice.report.uploadedPapers} · Downloaded{' '}
                {syncNotice.report.downloadedPapers} · Updated {syncNotice.report.updatedMetadata}{' '}
                · Deleted {syncNotice.report.deletedPapers} · Local/Cloud:{' '}
                {syncNotice.report.localActiveCount}/{syncNotice.report.remoteActiveCount}
                {syncNotice.report.syncedNotePapers > 0 &&
                  ` · Papers with note updates: ${syncNotice.report.syncedNotePapers}`}
                {syncNotice.report.failures.length > 0 &&
                  ` · Failures: ${syncNotice.report.failures.length}`}
              </span>
            ) : (
              <span>
                {syncNotice.error}{' '}
                {syncNotice.needsSetup && (
                  <Link to="/settings" className="ml-1 font-medium underline">
                    Configure Google Drive in Settings →
                  </Link>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="flex w-60 shrink-0 flex-col overflow-y-auto border-r border-stone-200 bg-stone-50/70 px-3 py-4">
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setSelectedFolderId('all')}
              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                selectedFolderId === 'all'
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-700 hover:bg-stone-200/70'
              }`}
            >
              <span className="flex items-center gap-2">
                <Library className="h-3.5 w-3.5" />
                All Papers
              </span>
              <span
                className={`text-[11px] tabular-nums ${
                  selectedFolderId === 'all' ? 'text-zinc-300' : 'text-zinc-400'
                }`}
              >
                {counts.total}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedFolderId('unfiled')}
              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                selectedFolderId === 'unfiled'
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-700 hover:bg-stone-200/70'
              }`}
            >
              <span className="flex items-center gap-2">
                <Inbox className="h-3.5 w-3.5" />
                Unfiled
              </span>
              <span
                className={`text-[11px] tabular-nums ${
                  selectedFolderId === 'unfiled' ? 'text-zinc-300' : 'text-zinc-400'
                }`}
              >
                {counts.unfiled}
              </span>
            </button>
          </div>

          <FolderTree
            folders={folders}
            selectedFolderId={selectedFolderId}
            onSelectFolder={setSelectedFolderId}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onDeleteFolder={handleDeleteFolder}
          />

          <TagSidebar
            tags={tags}
            selectedTag={selectedTag}
            onSelectTag={setSelectedTag}
          />
        </aside>

        {/* Main Content */}
        <main className="flex flex-1 flex-col overflow-hidden bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-6 py-2.5">
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <span className="font-semibold text-zinc-900">{activeFolderName}</span>
              {selectedTag && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                  #{selectedTag}
                  <button
                    type="button"
                    onClick={() => setSelectedTag(null)}
                    className="hover:text-blue-950"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              <span className="text-zinc-400">· {papers.length} shown</span>
            </div>

            {/* Read Status Filter Pills */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setSelectedReadStatus(null)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  selectedReadStatus === null
                    ? 'bg-zinc-900 text-white'
                    : 'bg-stone-100 text-zinc-600 hover:bg-stone-200'
                }`}
              >
                All
              </button>
              {READ_STATUS_OPTIONS.map((opt) => {
                const active = selectedReadStatus === opt.value;
                const cnt = counts.byReadStatus?.[opt.value] ?? 0;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setSelectedReadStatus(active ? null : opt.value)}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-zinc-900 text-white'
                        : 'bg-stone-100 text-zinc-600 hover:bg-stone-200'
                    }`}
                  >
                    <span>{opt.label}</span>
                    <span
                      className={`text-[10px] tabular-nums ${
                        active ? 'text-zinc-300' : 'text-zinc-400'
                      }`}
                    >
                      {cnt}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <PaperTable
            papers={papers}
            loading={loading}
            sort={sort}
            order={order}
            onChangeSort={handleSortChange}
            onEditPaper={setEditingPaper}
            onDeletePaper={handleDeletePaper}
            onTagClick={(tag) => setSelectedTag(tag)}
            onStatusChange={(paper, next) => void handleStatusChange(paper, next)}
          />
        </main>
      </div>

      <LocalImportModal
        open={importOpen}
        folders={folders}
        availableTags={tags}
        defaultFolderId={selectedFolderId}
        onClose={() => setImportOpen(false)}
        onImported={() => void loadLibrary()}
      />

      <EditPaperModal
        paper={editingPaper}
        folders={folders}
        availableTags={tags}
        onClose={() => setEditingPaper(null)}
        onSaved={() => void loadLibrary()}
      />

      <SyncButtonModal
        open={Boolean(syncNotice)}
        report={syncNotice?.report ?? null}
        error={syncNotice?.error ?? null}
        needsSetup={syncNotice?.needsSetup}
        onClose={() => setSyncNotice(null)}
      />
    </div>
  );
}
