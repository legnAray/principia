import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ulid } from 'ulid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeNote } from '@principia/shared';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';

describe('Paper notes and local recovery', () => {
  let dir: string;
  let ctx: PrincipiaAppContext;
  let id: string;
  let url: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'principia-notes-'));
    const sourcePath = path.join(dir, 'sample.pdf');
    await fs.writeFile(sourcePath, '%PDF-1.4\n' + ' '.repeat(600) + '\n%%EOF');
    ctx = await createPrincipiaApp({ dataDir: path.join(dir, 'lib') });
    const paper = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-local',
      payload: { sourcePath, title: 'Fixture paper', authors: [], publishedDate: '2025-01-01' },
    });
    expect(paper.statusCode, paper.body).toBe(201);
    id = paper.json().id;
    url = '/api/papers/' + id + '/notes';
  });

  afterEach(async () => {
    await ctx.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('replays a lost creation response without duplicating or resurrecting a note', async () => {
    const key = ulid();
    const create = (requestId: string, text = 'Same words') =>
      ctx.app.inject({
        method: 'POST',
        url,
        payload: { text },
        headers: { 'idempotency-key': requestId },
      });
    const [first, retry] = await Promise.all([create(key), create(key)]);
    expect(first.json()).toEqual(retry.json());
    expect(first.json().notes).toHaveLength(1);
    expect((await create(key, 'different words')).statusCode).toBe(409);
    expect((await create('invalid')).statusCode).toBe(400);
    expect((await create(ulid())).json().notes).toHaveLength(2);
    const edit = await ctx.app.inject({
      method: 'PUT',
      url: url + '/' + first.json().savedRevision,
      payload: { text: 'revised' },
    });
    expect((await create(key)).statusCode).toBe(409);
    await ctx.app.inject({ method: 'DELETE', url: url + '/' + edit.json().savedRevision });
    await ctx.app.inject({ method: 'DELETE', url: url + '/history' });
    expect((await create(key)).statusCode).toBe(409);
    const state = (await ctx.app.inject({ url })).json();
    expect(state.notes).toHaveLength(1);
    expect(state.retired).toContain(key);
  });

  it('searches only live revisions, restores deleted text as a copy and keeps history off Drive', async () => {
    const text = '# 模型结构\n\n唯一检索词';
    const first = (
      await ctx.app.inject({ method: 'POST', url, payload: { text, page: 2 } })
    ).json();
    const hit = (
      await ctx.app.inject({ url: '/api/notes/search?q=' + encodeURIComponent('唯一检索词') })
    ).json();
    expect(hit.hits).toMatchObject([
      { paperId: id, revision: first.savedRevision, title: '模型结构', page: 2 },
    ]);
    const second = (
      await ctx.app.inject({
        method: 'PUT',
        url: url + '/' + first.savedRevision,
        payload: { text: 'New version', page: 3 },
      })
    ).json();
    await ctx.app.inject({ method: 'DELETE', url: url + '/' + second.savedRevision });
    const { history } = (await ctx.app.inject({ url: url + '/history' })).json();
    expect(history.map((h: { reason: string }) => h.reason)).toEqual(['delete', 'edit']);
    expect(decodeNote(history[1].saved.note)).toBe(text);
    expect((await ctx.app.inject({ url: '/api/notes/search?q=version' })).json().hits).toEqual([]);
    expect(
      await fs.readFile(path.join(ctx.fsStore.getPaperDir(id), '.meta', 'notes.json'), 'utf8'),
    ).not.toContain('唯一检索词');
    const restored = (
      await ctx.app.inject({
        method: 'POST',
        url,
        payload: { text: decodeNote(history[1].saved.note), page: history[1].saved.page },
      })
    ).json();
    expect(restored.notes[0].key).not.toEqual(first.notes[0].key);
    expect(restored.notes[0].page).toBe(2);
    expect((await ctx.app.inject({ method: 'DELETE', url: url + '/history' })).statusCode).toBe(
      204,
    );
    expect((await ctx.app.inject({ url: url + '/history' })).json().history).toEqual([]);
    expect((await ctx.app.inject({ url })).json().notes).toEqual(restored.notes);
    await ctx.app.inject({ method: 'DELETE', url: url + '/' + restored.savedRevision });
    expect((await ctx.app.inject({ url: url + '/history' })).json().history).toHaveLength(1);
    await ctx.library.deletePaper(id);
    await expect(
      fs.stat(path.join(ctx.config.localDir, 'note-history', id + '.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
