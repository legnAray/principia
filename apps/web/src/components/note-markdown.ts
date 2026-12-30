import { InputRule, Node } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';
import { Paragraph } from '@tiptap/extension-paragraph';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import { StarterKit } from '@tiptap/starter-kit';

export interface Formula {
  latex: string;
  block: boolean;
  pos?: number;
}

export const mathOptions = { trust: false, throwOnError: false, maxSize: 20, maxExpand: 1000 };

// Use the same delimiters while typing as the stored Markdown and the paste parser.
const NoteInlineMath = InlineMath.extend({
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![\\$])\$([^$\n]+)\$$/,
        handler: ({ state, range, match }) => {
          const latex = match[1].trim();
          if (!latex) return null;
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex }));
        },
      }),
    ];
  },
});

const NoteBlockMath = BlockMath.extend({
  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$(?:([^$\n]+)\$\$)?$/,
        handler: ({ state, range, match }) => {
          const start = state.doc.resolve(range.from);
          if (range.from !== start.start() || range.to !== start.end()) return null;
          const parent = start.node(-1);
          let index = start.index(-1);
          let from = start.before();
          let latex = match[1]?.trim();
          // A closing $$ on its own line can finish a multi-line display equation.
          if (!match[1]) {
            const lines: string[] = [];
            while (index > 0) {
              const line = parent.child(--index);
              if (line.type.name !== 'paragraph') return null;
              from -= line.nodeSize;
              if (line.textContent.trim() === '$$') {
                latex = lines.reverse().join('\n').trim();
                break;
              }
              if (line.textContent.includes('$') || line.content.content.some((n) => !n.isText))
                return null;
              lines.push(line.textContent);
            }
          }
          if (!latex || !parent.canReplaceWith(index, start.indexAfter(-1), this.type)) return null;
          state.tr.replaceWith(from, start.after(), [
            this.type.create({ latex }),
            state.schema.nodes.paragraph.create(),
          ]);
        },
      }),
    ];
  },
});

// Marked treats model tokens such as <image> and <mask> as HTML. Keep their
// exact spelling as inert inline content, including when an entire line is a token.
const placeholder =
  /^<\/?(?!(?:br|p|strong|em|b|i|u|s|del|code|mark|a|span)\s*\/?>)[a-z][\w:.-]*\s*\/?>/i;
const ModelToken = Node.create({
  name: 'modelToken',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () => ({ raw: { default: '' } }),
  markdownTokenizer: {
    name: 'modelToken',
    level: 'inline',
    start: '<',
    tokenize(src) {
      const raw = placeholder.exec(src)?.[0];
      if (raw) return { type: 'modelToken', raw };
    },
  },
  parseMarkdown: (token) => ({ type: 'modelToken', attrs: { raw: token.raw } }),
  renderMarkdown: (node) => node.attrs?.raw ?? '',
  renderHTML: ({ node }) => ['span', {}, node.attrs.raw],
});

// Retain existing image references without requesting remote files from a private note.
const ImageReference = Node.create({
  name: 'image',
  inline: true,
  group: 'inline',
  atom: true,
  addAttributes: () => ({ raw: { default: '' }, alt: { default: '' } }),
  parseMarkdown: (token) => ({
    type: 'image',
    attrs: { raw: token.raw, alt: token.text },
  }),
  renderMarkdown: (node) => node.attrs?.raw ?? '',
  renderHTML: ({ node }) => ['span', { class: 'note-image' }, node.attrs.alt || 'Image'],
});

// The default Markdown paragraph parser unwraps standalone images as block nodes.
// Our inert references are inline, even when one occupies the entire line.
const NoteParagraph = Paragraph.extend({
  markdownTokenizer: {
    name: 'modelTokenLine',
    level: 'block',
    start: () => -1,
    tokenize(src) {
      const token = placeholder.exec(src)?.[0];
      if (!token) return;
      const end = /^[ \t]*(?:\n|$)/.exec(src.slice(token.length));
      if (!end) return;
      return {
        type: 'paragraph',
        raw: token + end[0],
        tokens: [{ type: 'modelToken', raw: token }],
      };
    },
  },
  parseMarkdown(token, helpers) {
    const { tokens } = token;
    if (tokens?.length === 1 && tokens[0].type === 'image') {
      return helpers.createNode('paragraph', {}, helpers.parseInline(tokens));
    }
    return this.parent!(token, helpers);
  },
});

export function noteExtensions(onEdit: (formula: Formula) => void) {
  return [
    StarterKit.configure({
      link: { openOnClick: false },
      trailingNode: false,
      paragraph: false,
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit,
    ImageReference,
    ModelToken,
    NoteParagraph,
    NoteInlineMath.configure({
      katexOptions: mathOptions,
      onClick: (node, pos) => onEdit({ latex: node.attrs.latex, block: false, pos }),
    }),
    NoteBlockMath.configure({
      katexOptions: { ...mathOptions, displayMode: true },
      onClick: (node, pos) => onEdit({ latex: node.attrs.latex, block: true, pos }),
    }),
    Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
  ];
}
