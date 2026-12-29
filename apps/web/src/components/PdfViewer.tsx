import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { PdfExcerpt } from './PdfExcerpt';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronDown, ChevronRight, ChevronUp, Search, X } from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerHandle {
  scrollToPage: (pageNumber: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  fitWidth: () => void;
}

interface OutlineNode {
  title: string;
  pageNumber: number | null;
  items: OutlineNode[];
}

interface SearchMatch {
  pageNumber: number;
  indexOnPage: number;
}

interface PdfViewerProps {
  onCapture: (text: string, page: number) => void;
  pdfUrl: string;
  initialPage: number;
  showOutline: boolean;
  showSearch: boolean;
  onCloseSearch: () => void;
  onDocumentLoaded: (numPages: number) => void;
  onPageChange: (page: number) => void;
  onScaleChange: (scale: number, isFitWidth: boolean) => void;
}

interface PageCardProps {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  defaultSize: { width: number; height: number };
  searchQuery: string;
  activeMatchOnPage: number | null;
  registerElement: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPageCard({
  pdf,
  pageNumber,
  scale,
  defaultSize,
  searchQuery,
  activeMatchOnPage,
  registerElement,
}: PageCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(pageNumber <= 3);
  const [dims, setDims] = useState<{ width: number; height: number }>({
    width: Math.round(defaultSize.width * scale),
    height: Math.round(defaultSize.height * scale),
  });
  const [renderedKey, setRenderedKey] = useState('');

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      registerElement(pageNumber, el);
    },
    [pageNumber, registerElement],
  );

  // Lazy visibility detection
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
          }
        }
      },
      { rootMargin: '800px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep placeholder aspect size updated on scale change before page renders
  useEffect(() => {
    setDims({
      width: Math.round(defaultSize.width * scale),
      height: Math.round(defaultSize.height * scale),
    });
  }, [defaultSize.width, defaultSize.height, scale]);

  // Render canvas + text layer when visible or scale changes
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;

    const renderPage = async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;

        const viewport = page.getViewport({ scale });
        const cssWidth = Math.floor(viewport.width);
        const cssHeight = Math.floor(viewport.height);
        setDims({ width: cssWidth, height: cssHeight });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        await renderTask.promise;
        if (cancelled) return;

        const textDiv = textLayerRef.current;
        if (textDiv) {
          textDiv.innerHTML = '';
          textDiv.style.setProperty('--total-scale-factor', String(scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textLayerInstance = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textDiv,
            viewport,
          });
          await textLayerInstance.render();
          if (!cancelled) {
            setRenderedKey(`${pageNumber}:${scale.toFixed(3)}`);
          }
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException') {
          console.error(`[PdfViewer] Failed rendering page ${pageNumber}:`, err);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
      if (textLayerInstance) {
        try {
          textLayerInstance.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdf, pageNumber, scale, visible]);

  // Apply search highlights on the rendered textLayer spans
  useEffect(() => {
    const textDiv = textLayerRef.current;
    if (!textDiv) return;
    const spans = textDiv.querySelectorAll('span');
    spans.forEach((span) => {
      span.classList.remove('pdf-search-hit', 'pdf-search-hit-active');
    });
    const q = searchQuery.trim().toLowerCase();
    if (!q) return;

    let hitIdx = 0;
    spans.forEach((span) => {
      const text = (span.textContent ?? '').toLowerCase();
      if (text.includes(q)) {
        if (activeMatchOnPage !== null && hitIdx === activeMatchOnPage) {
          span.classList.add('pdf-search-hit-active');
        } else {
          span.classList.add('pdf-search-hit');
        }
        hitIdx += 1;
      }
    });
  }, [searchQuery, activeMatchOnPage, renderedKey]);

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      style={{ width: `${dims.width}px`, height: `${dims.height}px` }}
      className="relative mx-auto mb-4 shrink-0 overflow-hidden bg-white shadow-sm ring-1 ring-stone-200/90"
    >
      <canvas ref={canvasRef} className="block" />
      <div ref={textLayerRef} className="textLayer" />
    </div>
  );
}

export const PdfViewer = forwardRef<PdfViewerHandle, PdfViewerProps>(function PdfViewer(
  {
    pdfUrl,
    initialPage,
    showOutline,
    showSearch,
    onCloseSearch,
    onCapture,
    onDocumentLoaded,
    onPageChange,
    onScaleChange,
  },
  ref,
) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [defaultSize, setDefaultSize] = useState({ width: 612, height: 792 });
  const [scale, setScale] = useState(1.2);
  const [fitWidthMode, setFitWidthMode] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Outline state
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [collapsedOutline, setCollapsedOutline] = useState<Record<string, boolean>>({});

  // In-PDF search state
  const [searchQuery, setSearchQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [searching, setSearching] = useState(false);
  const pageTextCacheRef = useRef<Map<number, string>>(new Map());
  const restoredInitialPageRef = useRef(false);

  const registerElement = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElsRef.current.set(pageNumber, el);
    } else {
      pageElsRef.current.delete(pageNumber);
    }
  }, []);

  const computeFitWidthScale = useCallback(
    (baseWidth: number) => {
      const container = scrollContainerRef.current;
      if (!container || baseWidth <= 0) return 1.2;
      const available = Math.max(320, container.clientWidth - 48);
      return Math.max(0.5, Math.min(2.5, Number((available / baseWidth).toFixed(3))));
    },
    [],
  );

  // Load PDF document
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setPdf(null);
    setNumPages(0);
    setOutline([]);
    pageTextCacheRef.current.clear();
    restoredInitialPageRef.current = false;

    const pdfjsAssetBase = `${window.location.origin}/pdfjs`;
    const loadingTask = pdfjsLib.getDocument({
      url: pdfUrl,
      wasmUrl: `${pdfjsAssetBase}/wasm/`,
      iccUrl: `${pdfjsAssetBase}/iccs/`,
      cMapUrl: `${pdfjsAssetBase}/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${pdfjsAssetBase}/standard_fonts/`,
      disableRange: false,
      disableStream: false,
    });

    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          await doc.destroy();
          return;
        }
        const firstPage = await doc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        const size = { width: vp.width, height: vp.height };
        if (cancelled) {
          await doc.destroy();
          return;
        }

        setDefaultSize(size);
        setPdf(doc);
        setNumPages(doc.numPages);
        onDocumentLoaded(doc.numPages);

        if (fitWidthMode) {
          const nextScale = computeFitWidthScale(size.width);
          setScale(nextScale);
          onScaleChange(nextScale, true);
        }

        // Load outline/TOC
        try {
          const rawOutline = await doc.getOutline();
          if (rawOutline && !cancelled) {
            const resolveDestPage = async (dest: unknown): Promise<number | null> => {
              try {
                let resolved = dest;
                if (typeof dest === 'string') {
                  resolved = await doc.getDestination(dest);
                }
                if (Array.isArray(resolved) && resolved[0]) {
                  const refObj = resolved[0];
                  const idx = await doc.getPageIndex(refObj);
                  return idx + 1;
                }
              } catch {
                // ignore malformed dest
              }
              return null;
            };

            const convertNodes = async (
              items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>,
            ): Promise<OutlineNode[]> => {
              if (!items) return [];
              const out: OutlineNode[] = [];
              for (const item of items) {
                const pageNumber = await resolveDestPage(item.dest);
                const children = await convertNodes(item.items);
                out.push({ title: item.title, pageNumber, items: children });
              }
              return out;
            };
            const converted = await convertNodes(rawOutline);
            if (!cancelled) setOutline(converted);
          }
        } catch {
          // outline is optional
        }

        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError((err as Error).message || 'Failed to load PDF');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [pdfUrl]);

  // Refit width on container resize (e.g., opening/resizing Chat pane)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !fitWidthMode) return;
    const ro = new ResizeObserver(() => {
      const nextScale = computeFitWidthScale(defaultSize.width);
      setScale((prev) => {
        if (Math.abs(prev - nextScale) < 0.015) return prev;
        onScaleChange(nextScale, true);
        return nextScale;
      });
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [fitWidthMode, defaultSize.width, computeFitWidthScale, onScaleChange]);

  const scrollToPage = useCallback((targetPage: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, targetPage));
    const el = pageElsRef.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, [numPages]);

  // Restore initial saved reading page once pages are laid out
  useEffect(() => {
    if (!pdf || numPages === 0 || restoredInitialPageRef.current) return;
    restoredInitialPageRef.current = true;
    if (initialPage > 1 && initialPage <= numPages) {
      requestAnimationFrame(() => {
        scrollToPage(initialPage);
      });
    }
  }, [pdf, numPages, initialPage, scrollToPage]);

  // Track current visible page on scroll
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;

    let rafId = 0;
    const handleScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const containerRect = container.getBoundingClientRect();
        const midY = containerRect.top + containerRect.height * 0.35;
        let closestPage = 1;
        let closestDist = Infinity;

        for (const [pageNo, el] of pageElsRef.current.entries()) {
          const r = el.getBoundingClientRect();
          if (r.top <= midY && r.bottom >= midY) {
            closestPage = pageNo;
            break;
          }
          const dist = Math.abs((r.top + r.bottom) / 2 - midY);
          if (dist < closestDist) {
            closestDist = dist;
            closestPage = pageNo;
          }
        }
        onPageChange(closestPage);
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      container.removeEventListener('scroll', handleScroll);
    };
  }, [numPages, onPageChange]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToPage,
      zoomIn: () => {
        setFitWidthMode(false);
        setScale((prev) => {
          const next = Math.min(3, Number((prev + 0.15).toFixed(2)));
          onScaleChange(next, false);
          return next;
        });
      },
      zoomOut: () => {
        setFitWidthMode(false);
        setScale((prev) => {
          const next = Math.max(0.5, Number((prev - 0.15).toFixed(2)));
          onScaleChange(next, false);
          return next;
        });
      },
      fitWidth: () => {
        setFitWidthMode(true);
        const next = computeFitWidthScale(defaultSize.width);
        setScale(next);
        onScaleChange(next, true);
      },
    }),
    [scrollToPage, computeFitWidthScale, defaultSize.width, onScaleChange],
  );

  // Focus search input when opened
  useEffect(() => {
    if (showSearch) {
      setTimeout(() => searchInputRef.current?.focus(), 30);
    }
  }, [showSearch]);

  // Execute in-PDF search across pages
  useEffect(() => {
    if (!pdf || !showSearch) return;
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      setMatches([]);
      setActiveMatchIdx(0);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const runSearch = async () => {
      const found: SearchMatch[] = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        if (cancelled) return;
        let text = pageTextCacheRef.current.get(p);
        if (text === undefined) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          text = content.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .toLowerCase();
          pageTextCacheRef.current.set(p, text);
        }
        let pos = 0;
        let pageHitIdx = 0;
        while (true) {
          const idx = text.indexOf(q, pos);
          if (idx === -1) break;
          found.push({ pageNumber: p, indexOnPage: pageHitIdx });
          pageHitIdx += 1;
          pos = idx + q.length;
        }
      }
      if (!cancelled) {
        setMatches(found);
        setActiveMatchIdx(0);
        setSearching(false);
        if (found.length > 0) {
          scrollToPage(found[0].pageNumber);
        }
      }
    };

    const timer = setTimeout(() => void runSearch(), 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, searchQuery, showSearch, scrollToPage]);

  const jumpMatch = (delta: number) => {
    if (matches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + matches.length) % matches.length;
    setActiveMatchIdx(nextIdx);
    scrollToPage(matches[nextIdx].pageNumber);
  };

  const activeMatch = matches[activeMatchIdx] ?? null;

  const renderOutlineItems = (items: OutlineNode[], depth = 0, prefix = '') =>
    items.map((item, idx) => {
      const key = `${prefix}-${idx}`;
      const hasKids = item.items.length > 0;
      const isCollapsed = Boolean(collapsedOutline[key]);
      return (
        <div key={key}>
          <div
            className="flex items-start gap-1 rounded px-1.5 py-1 text-xs text-zinc-700 hover:bg-stone-100"
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
          >
            {hasKids ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsedOutline((prev) => ({ ...prev, [key]: !prev[key] }))
                }
                className="mt-0.5 shrink-0 text-zinc-400 hover:text-zinc-700"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            ) : (
              <span className="w-3 shrink-0" />
            )}
            <button
              type="button"
              disabled={item.pageNumber === null}
              onClick={() => {
                if (item.pageNumber !== null) scrollToPage(item.pageNumber);
              }}
              className="flex-1 text-left leading-snug disabled:opacity-50"
            >
              <span>{item.title}</span>
              {item.pageNumber !== null && (
                <span className="ml-1.5 font-mono text-[10px] text-zinc-400">
                  {item.pageNumber}
                </span>
              )}
            </button>
          </div>
          {hasKids && !isCollapsed && renderOutlineItems(item.items, depth + 1, key)}
        </div>
      );
    });

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-stone-200/70">
      {/* Outline / TOC Sidebar */}
      {showOutline && (
        <aside className="flex w-60 shrink-0 flex-col border-r border-stone-200 bg-white">
          <div className="border-b border-stone-100 px-3 py-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
            Contents
          </div>
          <div className="flex-1 overflow-y-auto p-1.5">
            {outline.length === 0 ? (
              <p className="px-2 py-4 text-xs text-zinc-400">No document outline available.</p>
            ) : (
              renderOutlineItems(outline)
            )}
          </div>
        </aside>
      )}

      {/* Main Scroll Viewport */}
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {showSearch && (
          <div className="absolute top-3 right-5 z-20 flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 shadow-md">
            <Search className="h-3.5 w-3.5 text-zinc-400" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Find in PDF..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  jumpMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                  onCloseSearch();
                }
              }}
              className="w-44 text-xs text-zinc-900 outline-none"
            />
            <span className="min-w-[44px] text-right font-mono text-[11px] text-zinc-400 tabular-nums">
              {searching
                ? '...'
                : searchQuery.trim()
                  ? matches.length > 0
                    ? `${activeMatchIdx + 1}/${matches.length}`
                    : '0/0'
                  : ''}
            </span>
            <button
              type="button"
              onClick={() => jumpMatch(-1)}
              disabled={matches.length === 0}
              className="rounded p-0.5 text-zinc-500 hover:bg-stone-100 disabled:opacity-30"
              title="Previous match"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => jumpMatch(1)}
              disabled={matches.length === 0}
              className="rounded p-0.5 text-zinc-500 hover:bg-stone-100 disabled:opacity-30"
              title="Next match"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setMatches([]);
                onCloseSearch();
              }}
              className="rounded p-0.5 text-zinc-400 hover:bg-stone-100 hover:text-zinc-700"
              title="Close search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <PdfExcerpt container={scrollContainerRef} onCapture={onCapture}/>
        <div ref={scrollContainerRef} className="flex-1 overflow-auto px-4 py-6">
          {loading && (
            <div className="flex h-full items-center justify-center text-sm text-zinc-500">
              Loading PDF...
            </div>
          )}
          {loadError && (
            <div className="mx-auto max-w-md rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              Failed to open PDF: {loadError}
            </div>
          )}
          {!loading && !loadError && pdf && (
            <div className="flex flex-col items-center">
              {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNumber) => (
                <PdfPageCard
                  key={pageNumber}
                  pdf={pdf}
                  pageNumber={pageNumber}
                  scale={scale}
                  defaultSize={defaultSize}
                  searchQuery={showSearch ? searchQuery : ''}
                  activeMatchOnPage={
                    activeMatch && activeMatch.pageNumber === pageNumber
                      ? activeMatch.indexOnPage
                      : null
                  }
                  registerElement={registerElement}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
