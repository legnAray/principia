import { useEffect, useState, type RefObject } from 'react';
import { NotebookPen } from 'lucide-react';

type Excerpt = { text: string; page: number; left: number; top: number };

// Quote each page independently. Keep the citation a normal Markdown link so it
// survives edits, export and sync without introducing a custom storage format.
function selectedText(root: HTMLElement): Excerpt | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const parts: string[] = [];
  let page = 0;
  for (const layer of root.querySelectorAll<HTMLElement>('.textLayer')) {
    if (!range.intersectsNode(layer)) continue;
    const number = Number(layer.closest<HTMLElement>('[data-page-number]')?.dataset.pageNumber);
    if (!number) continue;
    const clip = range.cloneRange();
    if (!layer.contains(clip.startContainer)) clip.setStart(layer, 0);
    if (!layer.contains(clip.endContainer)) clip.setEnd(layer, layer.childNodes.length);
    const text = clip.toString().replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (!page) page = number;
    const escaped = text.replace(/[\\`*_[\]<>$#~|]/g, '\\$&');
    parts.push('> ' + escaped + '\n>\n> [Page ' + number + '](#page=' + number + ')');
  }
  if (!parts.length) return null;
  const box = range.getBoundingClientRect();
  return {
    text: parts.join('\n\n'),
    page,
    left: Math.max(8, Math.min(window.innerWidth - 152, box.left + box.width / 2 - 68)),
    top: box.top > 48 ? box.top - 42 : Math.min(window.innerHeight - 42, box.bottom + 6),
  };
}

export function PdfExcerpt({
  container,
  onCapture,
}: {
  container: RefObject<HTMLDivElement | null>;
  onCapture: (text: string, page: number) => void;
}) {
  const [excerpt, setExcerpt] = useState<Excerpt | null>(null);
  useEffect(() => {
    const update = () => setExcerpt(container.current ? selectedText(container.current) : null);
    const hide = () => setExcerpt(null);
    document.addEventListener('selectionchange', update);
    window.addEventListener('resize', hide);
    const el = container.current;
    el?.addEventListener('scroll', hide);
    return () => {
      document.removeEventListener('selectionchange', update);
      window.removeEventListener('resize', hide);
      el?.removeEventListener('scroll', hide);
    };
  }, [container]);
  if (!excerpt) return null;
  return (
    <button
      type="button"
      className="fixed z-40 inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-medium text-white shadow-lg hover:bg-zinc-700"
      style={{ top: excerpt.top, left: excerpt.left }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onCapture(excerpt.text, excerpt.page);
        window.getSelection()?.removeAllRanges();
        setExcerpt(null);
      }}
    >
      <NotebookPen size={15} />
      Add to Notes
    </button>
  );
}
