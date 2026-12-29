import { getSchema } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { decodeNote, encodeNote } from '@principia/shared';
import { describe, expect, it } from 'vitest';
import { noteExtensions } from './note-markdown';

const extensions = noteExtensions(() => {});
const schema = getSchema(extensions);
const markdown = new MarkdownManager({
  extensions,
  markedOptions: { gfm: true, breaks: true },
});

function roundTrip(text: string) {
  const doc = schema.nodeFromJSON(markdown.parse(text));
  doc.check();
  const saved = encodeNote(markdown.serialize(doc.toJSON()));
  const restored = schema.nodeFromJSON(markdown.parse(decodeNote(saved)));
  expect(restored.eq(doc)).toBe(true);
  return restored;
}

describe('Paper note editing', () => {
  it('round-trips literal model tokens even after editing another paragraph', () => {
    const text = '模型输入 <image>，目标 <mask>，动作 <action_1>。\n\n<image>\n\n结论';
    const doc = roundTrip(text);
    const edited = doc.toJSON();
    edited.content[2].content[0].text += '。';
    expect(markdown.serialize(edited)).toBe(text + '。');
    expect(doc.firstChild?.child(1).type.name).toBe('modelToken');
    expect(doc.child(1).firstChild?.attrs.raw).toBe('<image>');
  });

  it('leaves math, inline code and fenced code containing model tokens untouched', () => {
    const text = 'Code `<image>` and $x < y$.\n\n~~~txt\n<mask>\n~~~';
    const doc = roundTrip(text);
    expect(doc.firstChild?.child(1).marks[0].type.name).toBe('code');
    expect(doc.firstChild?.child(3).type.name).toBe('inlineMath');
    expect(doc.child(1).textContent).toBe('<mask>');
  });

  it('renders a heading directly after a line in a plain Markdown draft', () => {
    const doc = roundTrip('原文\n## 二级标题\n### 细节');
    expect(doc.child(1).type.name).toBe('heading');
    expect(doc.child(1).attrs.level).toBe(2);
    expect(doc.child(1).textContent).toBe('二级标题');
    expect(doc.child(2).attrs.level).toBe(3);
  });

  it('keeps inline and display LaTeX intact across storage and reopening', () => {
    const doc = roundTrip('# Notes\n\n结果 $\\Delta z_t$。\n\n$$\n\\sum_{t=1}^T z_t^2\n$$');
    expect(doc.child(0).attrs.level).toBe(1);
    expect(doc.child(1).child(1).type.name).toBe('inlineMath');
    expect(doc.child(1).child(1).attrs.latex).toBe('\\Delta z_t');
    expect(doc.child(2).type.name).toBe('blockMath');
    expect(doc.child(2).attrs.latex).toBe('\\sum_{t=1}^T z_t^2');
  });

  it('preserves code, tasks, rich text and remote references without embedding images', () => {
    const doc = roundTrip(
      '**Bold** and `$x$`\n\n- [x] Read\n- [ ] Repeat\n\n![figure](https://example.org/file.png)',
    );
    expect(doc.child(0).lastChild?.marks[0].type.name).toBe('code');
    expect(doc.child(1).type.name).toBe('taskList');
    const image = doc.child(2).child(0);
    expect(image.attrs.raw).toBe('![figure](https://example.org/file.png)');
    expect(image.type.spec.toDOM?.(image)).toEqual(['span', { class: 'note-image' }, 'figure']);
  });
});
