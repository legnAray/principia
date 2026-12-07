import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';
import { parseArxivAtomXml } from './arxiv.js';

const ATTENTION_ATOM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <updated>2023-08-02T00:41:18Z</updated>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All
      You Need</title>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <author><name>Niki Parmar</name></author>
  </entry>
</feed>
`;

function makeRealisticPdfBuffer(): Buffer {
  const pad = '% '.concat('0123456789abcdef'.repeat(90), '\n');
  return Buffer.from(
    `%PDF-1.5
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
${pad}xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`,
    'utf8',
  );
}

describe('M3 arXiv Importer', () => {
  let tmpRoot: string;
  let dataDir: string;
  let ctx: PrincipiaAppContext;
  let fetchedUrls: string[];
  let fetchedUserAgents: string[];

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'principia-m3-test-'));
    dataDir = path.join(tmpRoot, 'library');
    fetchedUrls = [];
    fetchedUserAgents = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      fetchedUrls.push(url);
      const ua = new Headers(init?.headers).get('user-agent') ?? '';
      fetchedUserAgents.push(ua);

      if (url.includes('export.arxiv.org/api/query')) {
        return new Response(ATTENTION_ATOM_XML, {
          status: 200,
          headers: { 'Content-Type': 'application/atom+xml' },
        });
      }
      if (url === 'https://arxiv.org/pdf/1706.03762.pdf') {
        const pdf = makeRealisticPdfBuffer();
        return new Response(new Uint8Array(pdf), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    ctx = await createPrincipiaApp({ dataDir, port: 4197, arxivFetch: mockFetch });
  });

  afterEach(async () => {
    await ctx.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('parses Atom XML using <published> (earliest v1 date), never <updated>', () => {
    const parsed = parseArxivAtomXml(ATTENTION_ATOM_XML, '1706.03762');
    expect(parsed).toEqual({
      arxivId: '1706.03762',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'],
      publishedDate: '2017-06-12',
    });
  });

  it('imports https://arxiv.org/abs/1706.03762v7 with canonical ID, earliest date, latest PDF, and detects duplicates', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-arxiv',
      headers: {
        origin: 'chrome-extension://testextensionid',
        'x-principia-token': ctx.token,
      },
      payload: {
        input: 'https://arxiv.org/abs/1706.03762v7',
        tags: ['transformer'],
      },
    });

    expect(res.statusCode).toBe(201);
    const paper = res.json();
    expect(paper.arxivId).toBe('1706.03762');
    expect(paper.publishedDate).toBe('2017-06-12'); // v1 earliest, NOT 2023-08-02!
    expect(paper.title).toBe('Attention Is All You Need');
    expect(paper.pdfFilename).toBe('Attention Is All You Need.pdf');
    expect(paper.source).toBe('arxiv');
    expect(paper.readStatus).toBe('not_reading');

    // Verify polite User-Agent and unversioned latest PDF URL
    expect(fetchedUrls).toEqual([
      'https://export.arxiv.org/api/query?id_list=1706.03762',
      'https://arxiv.org/pdf/1706.03762.pdf',
    ]);
    expect(fetchedUserAgents.every((ua) => ua.includes('Principia/'))).toBe(true);

    // Verify PDF exists on disk
    const pdfDiskPath = path.join(dataDir, 'papers', paper.id, 'Attention Is All You Need.pdf');
    const stat = await fs.stat(pdfDiskPath);
    expect(stat.size).toBeGreaterThan(1024);

    // Duplicate import returns 409 ALREADY_EXISTS with existing paper
    const dupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-arxiv',
      payload: { input: 'https://arxiv.org/pdf/1706.03762v1.pdf' },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().code).toBe('ALREADY_EXISTS');
    expect(dupRes.json().paper.id).toBe(paper.id);
  });
});
