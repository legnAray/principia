import { describe, expect, it } from 'vitest';
import {
  isSafeBareFilename,
  normalizeDateString,
  normalizeTags,
  parseArxivId,
  sanitizePdfFilename,
} from './index.js';

describe('sanitizePdfFilename', () => {
  it('preserves clean English and CJK titles', () => {
    expect(sanitizePdfFilename('Attention Is All You Need')).toBe('Attention Is All You Need.pdf');
    expect(sanitizePdfFilename('基于注意力机制的神经网络研究')).toBe('基于注意力机制的神经网络研究.pdf');
  });

  it('replaces colons and strips unsafe filesystem characters', () => {
    expect(sanitizePdfFilename('GPT-4: Technical Report / Draft *v2*?')).toBe(
      'GPT-4 - Technical Report Draft v2.pdf',
    );
  });

  it('collapses newlines and tabs and strips leading dots', () => {
    expect(sanitizePdfFilename('  ...Deep\n\tLearning\r\n  Survey...  ')).toBe('Deep Learning Survey.pdf');
  });

  it('truncates very long titles cleanly to <= 124 chars including .pdf', () => {
    const longTitle = 'A Very Long Academic Paper Title '.repeat(10);
    const result = sanitizePdfFilename(longTitle);
    expect(result.endsWith('.pdf')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(124);
    expect(isSafeBareFilename(result)).toBe(true);
  });

  it('falls back to Untitled Paper when empty after cleaning', () => {
    expect(sanitizePdfFilename('   ///...***   ')).toBe('Untitled Paper.pdf');
  });
});

describe('isSafeBareFilename', () => {
  it('rejects traversal and hidden files', () => {
    expect(isSafeBareFilename('Attention.pdf')).toBe(true);
    expect(isSafeBareFilename('../secret.pdf')).toBe(false);
    expect(isSafeBareFilename('sub/file.pdf')).toBe(false);
    expect(isSafeBareFilename('.hidden.pdf')).toBe(false);
    expect(isSafeBareFilename('notpdf.txt')).toBe(false);
  });
});

describe('parseArxivId', () => {
  it('extracts canonical IDs from modern arXiv URLs and strips versions', () => {
    expect(parseArxivId('https://arxiv.org/abs/2612.05318')).toBe('2612.05318');
    expect(parseArxivId('https://arxiv.org/abs/1706.03762v7')).toBe('1706.03762');
    expect(parseArxivId('https://arxiv.org/pdf/1706.03762v1.pdf')).toBe('1706.03762');
    expect(parseArxivId('https://export.arxiv.org/abs/2401.12345v3?foo=bar')).toBe('2401.12345');
    expect(parseArxivId('arXiv:2303.08774v4')).toBe('2303.08774');
    expect(parseArxivId('2303.08774')).toBe('2303.08774');
  });

  it('handles legacy category/number arXiv IDs', () => {
    expect(parseArxivId('https://arxiv.org/abs/hep-th/9901001v2')).toBe('hep-th/9901001');
    expect(parseArxivId('math.GT/0309136v1')).toBe('math.gt/0309136');
  });

  it('returns null for non-arXiv URLs or garbage', () => {
    expect(parseArxivId('https://example.com/abs/1706.03762')).toBeNull();
    expect(parseArxivId('https://arxiv.org/list/cs.AI/recent')).toBeNull();
    expect(parseArxivId('not-an-id')).toBeNull();
  });
});

describe('normalizeDateString & normalizeTags', () => {
  it('normalizes full, partial, and ISO timestamp dates', () => {
    expect(normalizeDateString('2017-06-12T17:57:34Z')).toBe('2017-06-12');
    expect(normalizeDateString('2024-05')).toBe('2024-05-01');
    expect(normalizeDateString('2024')).toBe('2024-01-01');
    expect(normalizeDateString('2024-02-30')).toBeNull();
    expect(normalizeDateString('invalid')).toBeNull();
  });

  it('deduplicates tags case-insensitively', () => {
    expect(normalizeTags(['  LLM ', 'llm', 'Systems', '', '  '])).toEqual(['LLM', 'Systems']);
  });
});
