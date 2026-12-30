import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ListTree,
  Maximize2,
  MessageSquare,
  NotebookPen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PaperDetail, ReadStatus, TagCount } from '@principia/shared';
import { api, type FolderWithCount } from '../api/client';
import { PdfViewer, type PdfViewerHandle } from '../components/PdfViewer';
import { EditPaperModal } from '../components/EditPaperModal';
import { usePaperNotes } from '../components/usePaperNotes';
import { NotesDrawer } from '../components/NotesDrawer';
import { AcpChatDrawer } from '../components/AcpChatDrawer';
import { ReadStatusSelect } from '../components/ReadStatusSelect';

const readerTabs = [
  { id: 'notes', label: 'Notes', icon: NotebookPen },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
] as const;
type ReaderTab = (typeof readerTabs)[number]['id'];

export function ReaderPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <PaperReader key={id} id={id} /> : null;
}

function PaperReader({ id }: { id: string }) {
  const navigate = useNavigate();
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

  const [editOpen, setEditOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const model = usePaperNotes(id, searchParams.get('note'), searchParams.get('noteKey'));
  // Upgrade a working link from the revision-only reader before the first edit.
  useEffect(() => {
    const revision = searchParams.get('note');
    if (!revision || searchParams.has('noteKey')) return;
    const hit = model.notes?.find((n) => n.revision === revision);
    if (hit) {
      const next = new URLSearchParams(searchParams);
      next.set('noteKey', hit.key);
      setSearchParams(next, { replace: true });
    }
  }, [model.notes, searchParams, setSearchParams]);
  const [sidebar, setSidebar] = useState(() => {
    // Older links could request both panes. Prefer the note, especially for search results.
    const notes = searchParams.has('notes') || searchParams.has('note');
    const chat = !notes && searchParams.has('chat');
    const active: ReaderTab = chat ? 'chat' : 'notes';
    return { active, open: notes || chat, visited: { notes, chat } };
  });
  const [panelWidth, setPanelWidth] = useState(40);
  const draggingRef = useRef(false);
  const tabRefs = useRef<Partial<Record<ReaderTab, HTMLButtonElement | null>>>({});

  // Once visited, each tab stays mounted so the editor selection, chat draft
  // and live ACP connection survive tab switches and collapsing the sidebar.
  function showTab(tab: ReaderTab) {
    setSidebar((prev) => ({
      active: tab,
      open: true,
      visited: { ...prev.visited, [tab]: true },
    }));
  }

  function toggleSidebar() {
    if (sidebar.open) setSidebar((prev) => ({ ...prev, open: false }));
    else showTab(sidebar.active);
  }

  const revealPdf = useCallback(() => {
    // On small screens the panel covers the PDF, including linked pages and search.
    if (window.matchMedia('(width < 40rem)').matches) {
      setSidebar((prev) => ({ ...prev, open: false }));
    }
  }, []);

  const capture = (text: string, page: number, source: 'Chat' | 'PDF') => {
    const hasTarget =
      sidebar.open && sidebar.visited.notes && (source === 'Chat' || sidebar.active === 'notes');
    showTab('notes');
    void model.capture(text, page, source, hasTarget);
  };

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
        if (document.querySelector('dialog[open]')) return;
        e.preventDefault();
        revealPdf();
        setShowSearch(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [revealPdf]);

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
      setPanelWidth(pct);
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
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-1 border-b border-stone-200 bg-white px-2 py-1 sm:gap-x-2 sm:px-3 lg:h-12 lg:flex-nowrap lg:gap-3 lg:py-0">
        {/* Left: Back + Title */}
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
          <Link
            to="/"
            aria-label="Library"
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || (!model.dirty && !model.saving)) return;
              e.preventDefault();
              void model.persist().then((saved) => {
                if (
                  saved ||
                  window.confirm(
                    'This draft is still unsaved. Leave it in this tab and return to the library?',
                  )
                )
                  navigate('/');
              });
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-1 text-xs font-medium text-zinc-600 hover:bg-stone-100 hover:text-zinc-900 sm:px-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Library</span>
          </Link>
          <span className="hidden h-4 w-px shrink-0 bg-stone-200 sm:block" />
          <h1
            className="hidden truncate text-sm font-medium text-zinc-900 min-[460px]:block"
            title={paper.title}
          >
            {paper.title}
          </h1>
          <span className="hidden shrink-0 font-mono text-[11px] text-zinc-400 lg:inline">
            {paper.publishedDate}
          </span>
        </div>

        {/* Keep the sidebar switch reachable when the reader is in a narrow window. */}
        <div
          className={
            'order-last h-9 w-full items-center justify-center gap-0.5 sm:gap-1 lg:order-none lg:w-auto lg:shrink-0 ' +
            (sidebar.open ? 'hidden sm:flex' : 'flex')
          }
        >
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            title="Toggle Outline"
            className={`rounded p-1.5 text-xs ${
              showOutline ? 'bg-stone-200 text-zinc-900' : 'text-zinc-600 hover:bg-stone-100'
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

          <span className="mx-1 hidden h-4 w-px bg-stone-200 sm:block" />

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
              isFitWidth ? 'bg-stone-200 text-zinc-900' : 'text-zinc-600 hover:bg-stone-100'
            }`}
          >
            <Maximize2 className="inline h-3 w-3 mr-1" />
            Fit
          </button>

          <span className="mx-1 hidden h-4 w-px bg-stone-200 sm:block" />

          <button
            type="button"
            onClick={() => setShowSearch((v) => !v)}
            title="Find in PDF (Ctrl+F)"
            className={`rounded p-1.5 ${
              showSearch ? 'bg-stone-200 text-zinc-900' : 'text-zinc-600 hover:bg-stone-100'
            }`}
          >
            <Search className="h-4 w-4" />
          </button>
        </div>

        {/* Right: Read Status + Edit Info + Notes and Chat */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <ReadStatusSelect
            value={paper.readStatus ?? 'not_reading'}
            onChange={(next: ReadStatus) => {
              setPaper((prev) => (prev ? { ...prev, readStatus: next } : prev));
              void api
                .updatePaper(paper.id, { readStatus: next })
                .then((updated) => setPaper((prev) => (prev ? { ...prev, ...updated } : prev)))
                .catch(() => {});
            }}
          />

          <button
            type="button"
            onClick={() => setEditOpen(true)}
            aria-label="Edit Info"
            className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-1.5 py-1 sm:px-2.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Edit Info</span>
          </button>

          <div
            role={sidebar.open ? 'tablist' : 'group'}
            aria-label="Reader sidebar"
            className="inline-flex items-center gap-0.5 rounded-lg border border-stone-200 bg-stone-100 p-0.5"
          >
            {readerTabs.map(({ id: tab, label, icon: Icon }) => {
              const selected = sidebar.open && sidebar.active === tab;
              return (
                <button
                  key={tab}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  id={'reader-tab-' + tab}
                  type="button"
                  role={sidebar.open ? 'tab' : undefined}
                  aria-label={label}
                  aria-selected={sidebar.open ? selected : undefined}
                  aria-controls={'reader-panel-' + tab}
                  tabIndex={sidebar.open && !selected ? -1 : 0}
                  title={label}
                  disabled={model.blocked}
                  onClick={() => showTab(tab)}
                  onKeyDown={(event) => {
                    if (event.altKey || event.metaKey || event.ctrlKey) return;
                    let next: ReaderTab;
                    switch (event.key) {
                      case 'Home':
                        next = 'notes';
                        break;
                      case 'End':
                        next = 'chat';
                        break;
                      case 'ArrowLeft':
                      case 'ArrowRight':
                        next = tab === 'notes' ? 'chat' : 'notes';
                        break;
                      default:
                        return;
                    }
                    event.preventDefault();
                    showTab(next);
                    tabRefs.current[next]?.focus();
                  }}
                  className={
                    'inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors sm:px-2.5 focus-visible:outline-2 focus-visible:outline-blue-500 ' +
                    (selected
                      ? 'bg-white text-blue-700 shadow-sm ring-1 ring-stone-200/80'
                      : 'text-zinc-600 hover:bg-stone-200/70 hover:text-zinc-900')
                  }
                >
                  <Icon className="hidden h-3.5 w-3.5 min-[390px]:block" />
                  {label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-label={sidebar.open ? 'Close sidebar' : 'Open sidebar'}
            title={sidebar.open ? 'Close sidebar' : 'Open sidebar'}
            aria-expanded={sidebar.open}
            aria-controls="reader-sidebar"
            disabled={model.blocked}
            onClick={toggleSidebar}
            className="rounded p-1.5 text-zinc-600 hover:bg-stone-100"
          >
            {sidebar.open ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </div>
      </header>

      {/* Main Content Split Pane */}
      <div ref={splitRef} className="relative flex flex-1 overflow-hidden">
        <div
          className={
            'h-full min-w-0 flex-1 overflow-hidden' + (sidebar.open ? ' max-sm:invisible' : '')
          }
        >
          <PdfViewer
            ref={viewerRef}
            pdfUrl={`${api.paperPdfUrl(paper.id)}?v=${encodeURIComponent(paper.pdfFilename)}`}
            initialPage={paper.lastPage || 1}
            showOutline={showOutline}
            showSearch={showSearch}
            onCloseSearch={() => setShowSearch(false)}
            onCapture={(text, page) => capture(text, page, 'PDF')}
            onDocumentLoaded={setNumPages}
            onPageChange={handlePageChange}
            onScaleChange={handleScaleChange}
          />
        </div>

        {sidebar.open && (
          <div
            onMouseDown={() => {
              draggingRef.current = true;
              document.body.style.cursor = 'col-resize';
              document.body.style.userSelect = 'none';
            }}
            className="hidden w-1.5 shrink-0 cursor-col-resize bg-stone-200 transition-colors hover:bg-blue-400 sm:block"
            title="Drag to resize"
          />
        )}
        <div
          id="reader-sidebar"
          hidden={!sidebar.open}
          className="h-full shrink-0 overflow-hidden border-stone-200 bg-white max-sm:absolute max-sm:inset-0 max-sm:min-w-full sm:border-l"
          style={{ width: 'clamp(320px, ' + panelWidth + '%, 65%)' }}
        >
          <div
            role="tabpanel"
            id="reader-panel-notes"
            aria-labelledby="reader-tab-notes"
            hidden={sidebar.active !== 'notes'}
            className="h-full"
          >
            {sidebar.visited.notes && (
              <NotesDrawer
                paperId={paper.id}
                model={model}
                currentPage={currentPage}
                onJump={(page) => {
                  revealPdf();
                  viewerRef.current?.scrollToPage(page);
                }}
              />
            )}
          </div>
          <div
            role="tabpanel"
            id="reader-panel-chat"
            aria-labelledby="reader-tab-chat"
            hidden={sidebar.active !== 'chat'}
            className="h-full"
          >
            {sidebar.visited.chat && (
              <AcpChatDrawer
                paper={paper}
                visible={sidebar.open && sidebar.active === 'chat'}
                page={currentPage}
                note={sidebar.visited.notes ? model.draft : null}
                selection={model.selection}
                applied={model.applied}
                onAdd={(text) => capture(text, currentPage, 'Chat')}
                onReview={(proposal) => {
                  showTab('notes');
                  void model.propose(proposal, 'Review AI suggestion');
                }}
              />
            )}
          </div>
        </div>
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
