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

  it('returns 405 on GET/DELETE for authenticated MCP requests, skips binding before listen, and deletes recovered notes', async () => {
    // Before app.listen(), ChatNoteTools must refuse to bind an empty-URL MCP server
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/api/chat-tools/notes' })).statusCode,
    ).toBe(403);
    expect(
      (await ctx.app.inject({ method: 'DELETE', url: '/api/chat-tools/notes' })).statusCode,
    ).toBe(403);

    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const mock = fileURLToPath(new URL('./fixtures/notes-agent.mjs', import.meta.url));
    await ctx.fsStore.writeAgentsConfig({
      defaultAgentId: 'test',
      agents: [{ id: 'test', name: 'Test', command: process.execPath, args: [mock], env: {} }],
    });

    // Verify 405 Method Not Allowed with Allow: POST when an authenticated MCP session probes GET/DELETE
    const chat = await ctx.chatStore.createChat(id, 'test');
    const unsub = await ctx.acpManager.subscribe(chat.id, () => {}, { autoConnect: false });
    await ctx.acpManager.handleClientEvent(chat.id, { type: 'connect' });

    // Extract active session token by checking bind() directly on a fresh ChatNoteTools bound to a listening server
    const { ChatNoteTools } = await import('./chat-note-tools.js');
    const { PaperNotes } = await import('../store/paper-notes.js');
    const unstartedTools = new ChatNoteTools(new PaperNotes(ctx.fsStore, ctx.index));
    expect(unstartedTools.bind(id, () => undefined)).toBeUndefined();

    // Register a second test route path or verify GET/DELETE via app.inject with a valid bound token:
    const activeNotes = new PaperNotes(ctx.fsStore, ctx.index);
    const liveTools = new ChatNoteTools(activeNotes);
    // Simulate listening endpoint by binding after register on an already-listening app
    const fastifyMod = await import('fastify');
    const miniApp = fastifyMod.default();
    liveTools.register(miniApp);
    await miniApp.listen({ port: 0, host: '127.0.0.1' });
    try {
      const bound = liveTools.bind(id, () => undefined);
      expect(bound).toBeDefined();
      const token = bound!.server.headers[0].value;

      const getRes = await miniApp.inject({
        method: 'GET',
        url: '/api/chat-tools/notes',
        headers: { 'x-principia-chat': token },
      });
      expect(getRes.statusCode).toBe(405);
      expect(getRes.headers.allow).toBe('POST');

      const delRes = await miniApp.inject({
        method: 'DELETE',
        url: '/api/chat-tools/notes',
        headers: { 'x-principia-chat': token },
      });
      expect(delRes.statusCode).toBe(405);
      expect(delRes.headers.allow).toBe('POST');

      // Browser Origin header is still rejected even with a valid token
      const corsRes = await miniApp.inject({
        method: 'GET',
        url: '/api/chat-tools/notes',
        headers: { 'x-principia-chat': token, origin: 'http://127.0.0.1:4177' },
      });
      expect(corsRes.statusCode).toBe(403);
      bound!.revoke();
    } finally {
      await miniApp.close();
    }
    unsub();

    // Verify DELETE /api/papers/:id/notes/recovery removes local recovered archive
    const saved = (
      await ctx.app.inject({ method: 'POST', url, payload: { text: 'Unsynced insight', page: 4 } })
    ).json();
    const meta = (await ctx.fsStore.readPaperMeta(id))!;
    await ctx.fsStore.writePaperMeta({
      ...meta,
      deletedAt: new Date().toISOString(),
      deletedNoteRevisions: [],
    });
    const rec = await activeNotes.reconcileDeletedPaper(id, []);
    expect(rec.count).toBe(1);
    expect(saved.notes).toHaveLength(1);
    expect((await ctx.app.inject({ url: '/api/notes/recovered' })).json().papers).toHaveLength(1);
    expect((await ctx.app.inject({ url: url + '/recovery' })).statusCode).toBe(200);

    const dismissRes = await ctx.app.inject({ method: 'DELETE', url: url + '/recovery' });
    expect(dismissRes.statusCode).toBe(204);
    expect((await ctx.app.inject({ url: '/api/notes/recovered' })).json().papers).toEqual([]);
    expect((await ctx.app.inject({ url: url + '/recovery' })).statusCode).toBe(404);
  });
});
