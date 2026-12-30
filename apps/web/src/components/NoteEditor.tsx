import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import katex from 'katex';
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Pilcrow,
  Quote,
  Redo2,
  Sigma,
  Strikethrough,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { mathOptions, noteExtensions, type Formula } from './note-markdown';
import './NoteEditor.css';

interface NoteEditorProps {
  text: string;
  disabled: boolean;
  onChange: (text: string) => void;
  onSelection: (text: string) => void;
  onJump: (page: number) => void;
}

function FormulaDialog({
  editor,
  formula,
  onClose,
}: {
  editor: Editor;
  formula: Formula;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const rendered = useRef<HTMLDivElement>(null);
  const [latex, setLatex] = useState(formula.latex);
  const [block, setBlock] = useState(formula.block);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('textarea')?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    katex.render(latex, rendered.current!, { ...mathOptions, displayMode: block });
  }, [latex, block]);

  function apply() {
    const value = latex.trim();
    if (!value) return;
    const pos = formula.pos;
    if (pos !== undefined) {
      if (block) editor.commands.updateBlockMath({ latex: value, pos });
      else editor.commands.updateInlineMath({ latex: value, pos });
    } else {
      const node = { type: block ? 'blockMath' : 'inlineMath', attrs: { latex: value } };
      editor.commands.insertContent(block ? [node, { type: 'paragraph' }] : node);
    }
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      aria-label="LaTeX formula"
      className="m-auto w-[min(26rem,90vw)] rounded-xl border border-stone-200 bg-white p-5 text-sm text-zinc-900 shadow-xl backdrop:bg-black/20"
      onCancel={onClose}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (
          (e.key === 'Enter' && !e.shiftKey && e.target instanceof HTMLTextAreaElement) ||
          ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's')
        ) {
          e.preventDefault();
          apply();
        }
      }}
    >
      <label className="block font-medium">
        LaTeX formula
        <textarea
          className="mt-3 block w-full resize-y rounded-md border border-stone-300 p-2 font-mono text-sm focus:outline-blue-500"
          rows={3}
          placeholder={'\\frac{a}{b} + x^2'}
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
        />
      </label>
      <div className="principia-prose my-3 min-h-12 overflow-auto p-2 text-center" ref={rendered} />
      <div className="flex items-center gap-3 text-xs">
        {formula.pos === undefined && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
            Separate line
          </label>
        )}
        <button className="ml-auto text-zinc-600 hover:underline" onClick={onClose}>
          Cancel
        </button>
        <button
          disabled={!latex.trim()}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-40"
          onClick={apply}
        >
          {formula.pos === undefined ? 'Insert' : 'Apply'}
        </button>
      </div>
    </dialog>
  );
}

export default function NoteEditor({
  text,
  disabled,
  onChange,
  onSelection,
  onJump,
}: NoteEditorProps) {
  const [formula, setFormula] = useState<Formula | null>(null);
  const extensions = useMemo(() => noteExtensions(setFormula), []);
  // ProseMirror owns the selection and composition. Never reset its document on keystrokes.
  const editor: Editor | null = useEditor({
    extensions,
    content: text,
    contentType: 'markdown',
    editable: !disabled,
    autofocus: text ? false : 'start',
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: 'principia-prose',
        role: 'textbox',
        'aria-label': 'Note text',
        'aria-multiline': 'true',
      },
      handleClick: (_view, _pos, event) => {
        const link = event.target instanceof Element && event.target.closest('a');
        const page = link && /^#page=(\d+)$/.exec(link.getAttribute('href') ?? '');
        if (!page) return false;
        event.preventDefault();
        onJump(Number(page[1]));
        return true;
      },
      handlePaste: (_view, event): boolean => {
        const data = event.clipboardData;
        const source = data?.getData('text/plain');
        if (!source || !editor?.markdown || editor.isActive('codeBlock') || editor.isActive('code'))
          return false;
        if (data?.getData('text/html').includes('data-pm-slice')) return false;
        if (!/(^|\n) {0,3}(#{1,6}\s|[-*+>] |\d+\. )|\$[^$]+\$|\*\*.+\*\*|!?\[.*\]\(/.test(source))
          return false;
        const blocks = editor.markdown.parse(source).content;
        const content =
          blocks?.length === 1 && blocks[0].type === 'paragraph' ? blocks[0].content : blocks;
        if (!content?.length) return false;
        if (content.at(-1)?.type === 'blockMath') content.push({ type: 'paragraph' });
        return editor.commands.insertContent(content);
      },
    },
    onSelectionUpdate: ({ editor }) => {
      const selection = editor.state.selection;
      const content = selection.content().content.toJSON();
      onSelection(
        selection.empty ? '' : (editor.markdown?.serialize({ type: 'doc', content }) ?? ''),
      );
    },
    onUpdate: ({ editor }) => {
      if (editor.state.selection.empty) onSelection('');
      onChange(editor.getMarkdown());
    },
  });

  useEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [disabled, editor]);

  if (!editor) return null;

  function tool(
    label: string,
    Icon: LucideIcon,
    action: () => void,
    active?: boolean,
    unavailable = false,
  ) {
    return (
      <button
        type="button"
        className="note-tool"
        aria-label={label}
        title={label}
        aria-pressed={active}
        disabled={disabled || unavailable}
        onMouseDown={(e) => e.preventDefault()}
        onClick={action}
      >
        <Icon size={17} strokeWidth={1.9} />
      </button>
    );
  }

  function insertFormula() {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    setFormula({ latex: editor.state.doc.textBetween(from, to, ' '), block: false });
  }

  return (
    <>
      <div role="toolbar" aria-label="Note formatting" className="note-toolbar">
        <div>
          {tool(
            'Paragraph',
            Pilcrow,
            () => editor.chain().focus().setParagraph().run(),
            editor.isActive('paragraph'),
          )}
          {tool(
            'Heading 1',
            Heading1,
            () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
            editor.isActive('heading', { level: 1 }),
          )}
          {tool(
            'Heading 2',
            Heading2,
            () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
            editor.isActive('heading', { level: 2 }),
          )}
          {tool(
            'Heading 3',
            Heading3,
            () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
            editor.isActive('heading', { level: 3 }),
          )}
        </div>
        <div>
          {tool(
            'Bold',
            Bold,
            () => editor.chain().focus().toggleBold().run(),
            editor.isActive('bold'),
          )}
          {tool(
            'Italic',
            Italic,
            () => editor.chain().focus().toggleItalic().run(),
            editor.isActive('italic'),
          )}
          {tool(
            'Strikethrough',
            Strikethrough,
            () => editor.chain().focus().toggleStrike().run(),
            editor.isActive('strike'),
          )}
          {tool(
            'Inline code',
            Code,
            () => editor.chain().focus().toggleCode().run(),
            editor.isActive('code'),
          )}
        </div>
        <div>
          {tool(
            'Bullet list',
            List,
            () => editor.chain().focus().toggleBulletList().run(),
            editor.isActive('bulletList'),
          )}
          {tool(
            'Numbered list',
            ListOrdered,
            () => editor.chain().focus().toggleOrderedList().run(),
            editor.isActive('orderedList'),
          )}
          {tool(
            'Quote',
            Quote,
            () => editor.chain().focus().toggleBlockquote().run(),
            editor.isActive('blockquote'),
          )}
          {tool('Insert formula', Sigma, insertFormula)}
        </div>
        <div>
          {tool(
            'Undo',
            Undo2,
            () => editor.chain().focus().undo().run(),
            undefined,
            !editor.can().undo(),
          )}
          {tool(
            'Redo',
            Redo2,
            () => editor.chain().focus().redo().run(),
            undefined,
            !editor.can().redo(),
          )}
        </div>
      </div>
      <EditorContent editor={editor} className="note-editor min-h-0 flex-1 overflow-auto" />
      {formula && (
        <FormulaDialog
          editor={editor}
          formula={formula}
          onClose={() => {
            setFormula(null);
            editor.commands.focus();
          }}
        />
      )}
    </>
  );
}
