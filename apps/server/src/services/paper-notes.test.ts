import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ulid } from 'ulid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeNote, type WsServerEvent } from '@principia/shared';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';

describe('Note tools and local recovery', () => {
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

  it('scopes agent reads to the current paper and saves pending changes to chat only', async () => {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const mock = fileURLToPath(new URL('./fixtures/notes-agent.mjs', import.meta.url));
    await ctx.fsStore.writeAgentsConfig({
      defaultAgentId: 'test',
      agents: [
        {
          id: 'test',
          name: 'Test',
          command: process.execPath,
          args: [mock],
          env: {},
        },
      ],
    });
    const saved = (
      await ctx.app.inject({ method: 'POST', url, payload: { text: '# My methods', page: 1 } })
    ).json();
    const chat = await ctx.chatStore.createChat(id, 'test');
    const events: WsServerEvent[] = [];
    const unsubscribe = await ctx.acpManager.subscribe(chat.id, (e) => events.push(e), {
      autoConnect: false,
    });
    await ctx.acpManager.handleClientEvent(chat.id, {
      type: 'prompt',
      text: 'propose an edit',
      noteRevision: saved.savedRevision,
      page: 5,
    });
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    expect(events.find((e) => e.type === 'session_config')).toMatchObject({
      supportsNoteTools: true,
    });
    expect(events.find((e) => e.type === 'note_proposal')).toMatchObject({
      proposal: { action: 'append', revision: saved.savedRevision },
    });
    const transcript = await ctx.chatStore.getChat(id, chat.id);
    expect(transcript?.messages.at(-1)?.noteProposals).toHaveLength(1);
    const proposalId = transcript?.messages.at(-1)?.noteProposals?.[0].id;
    expect(proposalId).toMatch(/^[0-9A-Z]{26}$/);
    expect(events.find((e) => e.type === 'note_proposal')).toMatchObject({
      proposal: { id: proposalId },
    });
    expect(transcript?.messages.at(-1)?.content).toContain('# My methods on page 5');
    expect((await ctx.app.inject({ url })).json().notes).toEqual(saved.notes);
    expect(
      (await ctx.app.inject({ method: 'POST', url: '/api/chat-tools/notes', payload: {} }))
        .statusCode,
    ).toBe(403);
    const sourcePath = path.join(dir, 'other.pdf');
    await fs.writeFile(sourcePath, '%PDF-1.4\n' + 'x'.repeat(601) + '\n%%EOF');
    const otherPaper = await ctx.app.inject({
      method: 'POST',
      url: '/api/papers/import-local',
      payload: { sourcePath, title: 'Other paper', authors: [], publishedDate: '2025-01-02' },
    });
    expect(otherPaper.statusCode).toBe(201);
    const otherUrl = '/api/papers/' + otherPaper.json().id + '/notes';
    const other = (
      await ctx.app.inject({
        method: 'POST',
        url: otherUrl,
        payload: { text: 'Private to other paper', page: null },
      })
    ).json();
    await ctx.acpManager.handleClientEvent(chat.id, {
      type: 'prompt',
      text: 'check scope ' + other.savedRevision,
    });
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    expect(events.filter((e) => e.type === 'note_proposal')).toHaveLength(1);
    expect((await ctx.chatStore.getChat(id, chat.id))?.messages.at(-1)?.content).toBe(
      'Foreign note blocked',
    );
    expect((await ctx.app.inject({ url: otherUrl })).json().notes).toEqual(other.notes);
    unsubscribe();
  }, 15000);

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
