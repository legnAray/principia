import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';

function makeSamplePdf(label = 'Hello Principia'): Buffer {
  const content = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
% ${label} ${'A'.repeat(256)}
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`;
  return Buffer.from(content, 'utf8');
}

describe('M1 Library Server, Storage, Folders, Tags & SQLite Cache', () => {
  let tmpRoot: string;
  let dataDir: string;
  let samplePdfPath: string;
  let ctx: PrincipiaAppContext;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'principia-m1-test-'));
    dataDir = path.join(tmpRoot, 'library');
    samplePdfPath = path.join(tmpRoot, 'source-paper.pdf');
    await fs.writeFile(samplePdfPath, makeSamplePdf('Attention'));
    ctx = await createPrincipiaApp({ dataDir, port: 4199 });
  });

  afterEach(async () => {
    await ctx.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('imports local PDF by path, serves Range 206, renames PDF on title edit, and remembers reading progress', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-local',
      payload: {
        sourcePath: samplePdfPath,
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        publishedDate: '2017-06-12',
        tags: ['Transformer', 'transformer', 'NLP'],
      },
    });
    expect(res.statusCode).toBe(201);
    const paper = res.json();
    expect(paper.pdfFilename).toBe('Attention Is All You Need.pdf');
    expect(paper.tags).toEqual(['Transformer', 'NLP']);
    expect(paper.publishedDate).toBe('2017-06-12');
    expect(paper.readStatus).toBe('not_reading');

    // Update readStatus and verify query filtering & status counts
    const statusPatch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/papers/${paper.id}`,
      payload: { readStatus: 'in_progress' },
    });
    expect(statusPatch.statusCode).toBe(200);
    expect(statusPatch.json().readStatus).toBe('in_progress');

    const filteredInProgress = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers?readStatus=in_progress',
    });
    expect(filteredInProgress.json().papers).toHaveLength(1);
    expect(filteredInProgress.json().counts.byReadStatus).toEqual({
      not_reading: 0,
      to_read: 0,
      in_progress: 1,
      read: 0,
    });

    const filteredRead = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers?readStatus=read',
    });
    expect(filteredRead.json().papers).toHaveLength(0);

    // Verify PDF exists on disk with sanitized title name
    const paperDir = path.join(dataDir, 'papers', paper.id);
    const files = await fs.readdir(paperDir);
    expect(files).toContain('Attention Is All You Need.pdf');

    // Verify Range 206 streaming
    const rangeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers/${paper.id}/pdf`,
      headers: { range: 'bytes=0-15' },
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.headers['content-range']).toMatch(/^bytes 0-15\/\d+$/);
    expect(rangeRes.rawPayload.toString('ascii')).toMatch(/^%PDF-1\.4/);

    // Verify reading progress does not alter meta.json updatedAt
    const beforeUpdatedAt = statusPatch.json().updatedAt;
    const progRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/papers/${paper.id}/progress`,
      payload: { page: 7 },
    });
    expect(progRes.statusCode).toBe(200);
    const detailRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers/${paper.id}`,
    });
    expect(detailRes.json().lastPage).toBe(7);
    expect(detailRes.json().updatedAt).toBe(beforeUpdatedAt);

    // Rename title -> PDF file on disk must also be renamed
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/papers/${paper.id}`,
      payload: { title: 'Attention: Revisited / 2026' },
    });
    expect(patchRes.statusCode).toBe(200);
    const renamed = patchRes.json();
    expect(renamed.pdfFilename).toBe('Attention - Revisited 2026.pdf');

    const filesAfterRename = await fs.readdir(paperDir);
    expect(filesAfterRename).toContain('Attention - Revisited 2026.pdf');
    expect(filesAfterRename).not.toContain('Attention Is All You Need.pdf');
  });

  it('rejects non-PDF files on local import', async () => {
    const fakePdf = path.join(tmpRoot, 'fake.pdf');
    await fs.writeFile(fakePdf, 'not a pdf file at all, just plain text');

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-local',
      payload: {
        sourcePath: fakePdf,
        title: 'Bad File',
        authors: [],
        publishedDate: '2026-01-01',
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('manages nested folders, prevents cycles, detaches papers on folder delete, and filters/searches accurately', async () => {
    const rootRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/folders',
      payload: { name: 'Machine Learning' },
    });
    const rootFolder = rootRes.json();

    const childRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/folders',
      payload: { name: 'LLMs', parentId: rootFolder.id },
    });
    const childFolder = childRes.json();

    // Attempt cycle: move parent under child -> must fail 400
    const cycleRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/folders/${rootFolder.id}`,
      payload: { parentId: childFolder.id },
    });
    expect(cycleRes.statusCode).toBe(400);

    // Import paper into child folder
    const paperRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-local',
      payload: {
        sourcePath: samplePdfPath,
        title: 'Scaling Laws for Neural Language Models',
        authors: ['Jared Kaplan'],
        publishedDate: '2020-01-23',
        folderIds: [childFolder.id],
        tags: ['scaling', 'llm'],
      },
    });
    const paper = paperRes.json();

    // Querying parent folder with includeSubfolders=true finds the paper
    const listParent = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers?folderId=${rootFolder.id}&includeSubfolders=true`,
    });
    expect(listParent.json().papers).toHaveLength(1);
    expect(listParent.json().papers[0].id).toBe(paper.id);

    // FTS search by author + tag filter
    const ftsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers?q=Kaplan&tag=LLM',
    });
    expect(ftsRes.json().papers).toHaveLength(1);

    // Deleting root folder soft-deletes both root and child, keeps paper alive as unfiled
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/folders/${rootFolder.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deletedFolderIds).toEqual(
      expect.arrayContaining([rootFolder.id, childFolder.id]),
    );

    const unfiledRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers?folderId=unfiled',
    });
    expect(unfiledRes.json().papers).toHaveLength(1);
    expect(unfiledRes.json().papers[0].folderIds).toEqual([]);
  });

  it('soft-deletes papers with tombstones and cleanly rebuilds SQLite cache from disk', async () => {
    const p1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: samplePdfPath,
          title: 'Active Paper',
          authors: ['Alice'],
          publishedDate: '2025-05-01',
          tags: ['keep'],
        },
      })
    ).json();

    const p2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: samplePdfPath,
          title: 'Deleted Paper',
          authors: ['Bob'],
          publishedDate: '2024-03-10',
          tags: ['remove'],
        },
      })
    ).json();

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/papers/${p2.id}`,
    });
    expect(delRes.statusCode).toBe(204);

    // PDF file removed, tombstone meta.json preserved
    const p2Meta = await ctx.fsStore.readPaperMeta(p2.id);
    expect(p2Meta?.deletedAt).not.toBeNull();
    await expect(
      fs.access(path.join(dataDir, 'papers', p2.id, p2.pdfFilename)),
    ).rejects.toThrow();

    // Close app, delete .local/index.sqlite completely, restart -> exact same state rebuilt!
    await ctx.close();
    await fs.rm(path.join(dataDir, '.local', 'index.sqlite'), { force: true });
    await fs.rm(path.join(dataDir, '.local', 'index.sqlite-wal'), { force: true });
    await fs.rm(path.join(dataDir, '.local', 'index.sqlite-shm'), { force: true });

    ctx = await createPrincipiaApp({ dataDir, port: 4199 });
    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/papers' });
    expect(listRes.json().papers).toHaveLength(1);
    expect(listRes.json().papers[0].id).toBe(p1.id);

    const tagsRes = await ctx.app.inject({ method: 'GET', url: '/api/tags' });
    expect(tagsRes.json().tags).toEqual([{ tag: 'keep', count: 1 }]);
  });

  it('enforces X-Principia-Token for chrome-extension origins', async () => {
    const unauthorized = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers',
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
    });
    expect(unauthorized.statusCode).toBe(401);

    const authorized = await ctx.app.inject({
      method: 'GET',
      url: '/api/papers',
      headers: {
        origin: 'chrome-extension://abcdefghijklmnop',
        'x-principia-token': ctx.token,
      },
    });
    expect(authorized.statusCode).toBe(200);
  });
});
