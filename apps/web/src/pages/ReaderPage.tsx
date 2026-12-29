import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ListTree,
  Maximize2,
  MessageSquare,
  NotebookPen,
  Pencil,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PaperDetail, ReadStatus, TagCount } from '@principia/shared';
import { api, type FolderWithCount } from '../api/client';
import { PdfViewer, type PdfViewerHandle } from '../components/PdfViewer';
import { EditPaperModal } from '../components/EditPaperModal';
import { NotesDrawer } from '../components/NotesDrawer';
import { AcpChatDrawer } from '../components/AcpChatDrawer';
import { ReadStatusSelect } from '../components/ReadStatusSelect';

export function ReaderPage() {
  const { id } = useParams<{ id: string }>();
  const viewerRef = useRef<PdfViewerHandle | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const saveProgressTimerRef = useRef<number | null>(null);

  const [paper, setPaper] = useState<PaperDetail | null>(null);
  const [folders, setFolders] = useState<FolderWithCount[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // PDF Controls
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [scale, setScale] = useState(1.2);
  const [isFitWidth, setIsFitWidth] = useState(true);
  const [showOutline, setShowOutline] = useState(false);
  const [showSearch, setShowSearch] = useState(false);

  // Modals & Chat Split Pane
  const [editOpen, setEditOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [searchParams] = useSearchParams();
  const [notesOpen, setNotesOpen] = useState(() => searchParams.has('notes'));
  const [drawerWidthPct, setDrawerWidthPct] = useState(40);
  const draggingRef = useRef(false);

  const loadPaper = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const [detail, foldersRes, tagsRes] = await Promise.all([
        api.getPaper(id),
        api.listFolders(),
        api.listTags(),
      ]);
      setPaper(detail);
      setFolders(foldersRes.folders);
      setTags(tagsRes.tags);
      setCurrentPage(detail.lastPage || 1);
      setPageInput(String(detail.lastPage || 1));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadPaper();
  }, [loadPaper]);

  // Ctrl+F / Cmd+F opens in-PDF search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setShowSearch(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handlePageChange = useCallback(
    (page: number) => {
      setCurrentPage(page);
      setPageInput(String(page));
      if (!id) return;
      if (saveProgressTimerRef.current !== null) {
        window.clearTimeout(saveProgressTimerRef.current);
      }
      saveProgressTimerRef.current = window.setTimeout(() => {
        void api.setReadingProgress(id, page).catch(() => {});
      }, 600);
    },
    [id],
  );

  useEffect(() => {
    return () => {
      if (saveProgressTimerRef.current !== null) {
        window.clearTimeout(saveProgressTimerRef.current);
      }
    };
  }, []);

  const handleScaleChange = useCallback((nextScale: number, fitWidth: boolean) => {
    setScale(nextScale);
    setIsFitWidth(fitWidth);
  }, []);

  // Resizable divider drag logic
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!draggingRef.current || !splitRef.current) return;
      const rect = splitRef.current.getBoundingClientRect();
      const rightWidth = rect.right - e.clientX;
      const pct = Math.max(25, Math.min(65, (rightWidth / rect.width) * 100));
      setDrawerWidthPct(pct);
    };
    const onMouseUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-stone-50 text-sm text-zinc-500">
        Opening paper...
      </div>
    );
  }

  if (error || !paper) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-stone-50 p-6">
        <p className="text-sm text-red-600">{error || 'Paper not found'}</p>
        <Link to="/" className="text-xs font-medium text-blue-600 hover:underline">
          ← Back to Library
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-stone-100">
      {/* Compact 48px Top Toolbar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-stone-200 bg-white px-3">
        {/* Left: Back + Title */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Link
            to="/"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-stone-100 hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Library
          </Link>
          <span className="h-4 w-px shrink-0 bg-stone-200" />
          <h1
            className="truncate text-sm font-medium text-zinc-900"
            title={paper.title}
          >
            {paper.title}
          </h1>
          <span className="hidden shrink-0 font-mono text-[11px] text-zinc-400 md:inline">
            {paper.publishedDate}
          </span>
        </div>

        {/* Center: Pure PDF Controls */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            title="Toggle Outline"
            className={`rounded p-1.5 text-xs ${
              showOutline
                ? 'bg-stone-200 text-zinc-900'
                : 'text-zinc-600 hover:bg-stone-100'
            }`}
          >
            <ListTree className="h-4 w-4" />
          </button>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const p = Number(pageInput);
              if (Number.isInteger(p) && p >= 1 && p <= numPages) {
                viewerRef.current?.scrollToPage(p);
              } else {
                setPageInput(String(currentPage));
              }
            }}
            className="mx-1 flex items-center gap-1 text-xs text-zinc-500"
          >
            <input
              type="text"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => setPageInput(String(currentPage))}
              className="w-10 rounded border border-stone-200 bg-stone-50 px-1 py-0.5 text-center font-mono text-xs text-zinc-900 outline-none focus:border-blue-500 focus:bg-white"
            />
            <span className="font-mono text-xs text-zinc-400">/ {numPages || '—'}</span>
          </form>

          <span className="mx-1 h-4 w-px bg-stone-200" />

          <button
            type="button"
            onClick={() => viewerRef.current?.zoomOut()}
            title="Zoom out"
            className="rounded p-1.5 text-zinc-600 hover:bg-stone-100"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="w-11 text-center font-mono text-xs text-zinc-600 tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => viewerRef.current?.zoomIn()}
            title="Zoom in"
            className="rounded p-1.5 text-zinc-600 hover:bg-stone-100"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => viewerRef.current?.fitWidth()}
            title="Fit width"
            className={`rounded px-2 py-1 text-[11px] font-medium ${
              isFitWidth
                ? 'bg-stone-200 text-zinc-900'
                : 'text-zinc-600 hover:bg-stone-100'
            }`}
          >
            <Maximize2 className="inline h-3 w-3 mr-1" />
            Fit
          </button>

          <span className="mx-1 h-4 w-px bg-stone-200" />

          <button
            type="button"
            onClick={() => setShowSearch((v) => !v)}
            title="Find in PDF (Ctrl+F)"
            className={`rounded p-1.5 ${
              showSearch
                ? 'bg-stone-200 text-zinc-900'
                : 'text-zinc-600 hover:bg-stone-100'
            }`}
          >
            <Search className="h-4 w-4" />
          </button>
        </div>

        {/* Right: Read Status + Edit Info + Notes and Chat */}
        <div className="flex shrink-0 items-center gap-2">
          <ReadStatusSelect
            value={paper.readStatus ?? 'not_reading'}
            onChange={(next: ReadStatus) => {
              setPaper((prev) => (prev ? { ...prev, readStatus: next } : prev));
              void api
                .updatePaper(paper.id, { readStatus: next })
                .then((updated) =>
                  setPaper((prev) => (prev ? { ...prev, ...updated } : prev)),
                )
                .catch(() => {});
            }}
          />

          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-stone-50"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Edit Info</span>
          </button>

          <button
            type="button"
            aria-label="Notes"
            aria-pressed={notesOpen}
            onClick={() => setNotesOpen((open) => !open)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
              notesOpen
                ? 'border-blue-200 bg-blue-50 text-blue-700'
                : 'border-stone-200 text-zinc-700 hover:bg-stone-50'
            }`}
          >
            <NotebookPen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Notes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setChatOpen(notesOpen || !chatOpen);
              setNotesOpen(false);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              chatOpen && !notesOpen
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'bg-zinc-900 text-white hover:bg-zinc-800'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Chat
          </button>
        </div>
      </header>

      {/* Main Content Split Pane */}
      <div ref={splitRef} className="flex flex-1 overflow-hidden">
        <div
          className="h-full overflow-hidden"
          style={{ width: chatOpen || notesOpen ? `${100 - drawerWidthPct}%` : '100%' }}
        >
          <PdfViewer
            ref={viewerRef}
            pdfUrl={`${api.paperPdfUrl(paper.id)}?v=${encodeURIComponent(paper.pdfFilename)}`}
            initialPage={paper.lastPage || 1}
            showOutline={showOutline}
            showSearch={showSearch}
            onCloseSearch={() => setShowSearch(false)}
            onDocumentLoaded={setNumPages}
            onPageChange={handlePageChange}
            onScaleChange={handleScaleChange}
          />
        </div>

        {(chatOpen || notesOpen) && (
          <>
            <div
              onMouseDown={() => {
                draggingRef.current = true;
                document.body.style.cursor = 'col-resize';
                document.body.style.userSelect = 'none';
              }}
              className="w-1.5 shrink-0 cursor-col-resize bg-stone-200 transition-colors hover:bg-blue-400"
              title="Drag to resize"
            />
            <div
              className="h-full shrink-0 overflow-hidden border-l border-stone-200 bg-white"
              style={{ width: `${drawerWidthPct}%` }}
            >
              {chatOpen && (
                <div className={notesOpen ? 'hidden' : 'h-full'}>
                  <AcpChatDrawer paper={paper} />
                </div>
              )}
              {notesOpen && (
                <NotesDrawer
                  key={paper.id}
                  paperId={paper.id}
                  currentPage={currentPage}
                  onJump={(page) => viewerRef.current?.scrollToPage(page)}
                  onClose={() => setNotesOpen(false)}
                />
              )}
            </div>
          </>
        )}
      </div>

      <EditPaperModal
        paper={editOpen ? paper : null}
        folders={folders}
        availableTags={tags}
        onClose={() => setEditOpen(false)}
        onSaved={(updated) => {
          setPaper((prev) => (prev ? { ...prev, ...updated } : prev));
          void api
            .listTags()
            .then((res) => setTags(res.tags))
            .catch(() => {});
        }}
      />
    </div>
  );
}
