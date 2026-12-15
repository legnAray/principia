import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WsServerEvent } from '@principia/shared';
import { createPrincipiaApp, type PrincipiaAppContext } from '../app.js';

function makeSamplePdf(): Buffer {
  return Buffer.from(
    `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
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
`,
    'utf8',
  );
}

/**
 * Tiny standards-compliant mock ACP v1 agent over stdio ndjson for deterministic M2 testing
 * of streaming chunks, tool calls, permission requests, and cwd anchoring.
 */
const MOCK_ACP_AGENT_JS = `
import fs from 'node:fs';
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 100;
const pendingClientReqs = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  // Response to our agent->client request (e.g. session/request_permission)
  if (msg.id !== undefined && !msg.method) {
    const resolver = pendingClientReqs.get(msg.id);
    if (resolver) {
      pendingClientReqs.delete(msg.id);
      resolver(msg.result);
    }
    return;
  }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'mock-acp-agent', version: '1.0.0' },
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: true },
        },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'mock_sess_1',
        modes: {
          currentModeId: 'agent',
          availableModes: [
            { id: 'read-only', name: 'Read-only' },
            { id: 'agent', name: 'Auto review' },
          ],
        },
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gpt-6.2-sol',
            options: [
              { value: 'gpt-6.2-sol', name: '6.2 Sol' },
              { value: 'gpt-6.2-astra', name: '6.2 Astra' },
            ],
          },
          {
            id: 'reasoning_effort',
            name: 'Reasoning effort',
            category: 'thought_level',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
          {
            id: 'fast-mode',
            name: 'Fast mode',
            category: 'speed',
            type: 'select',
            currentValue: 'off',
            options: [
              { value: 'off', name: 'Off' },
              { value: 'on', name: 'On' },
            ],
          },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/set_config_option') {
    const { configId, value } = msg.params;
    globalThis.__cfg = globalThis.__cfg || {
      model: 'gpt-6.2-sol',
      reasoning_effort: 'medium',
      'fast-mode': 'off',
    };
    globalThis.__cfg[configId] = value;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: globalThis.__cfg.model,
            options: [
              { value: 'gpt-6.2-sol', name: '6.2 Sol' },
              { value: 'gpt-6.2-astra', name: '6.2 Astra' },
            ],
          },
          {
            id: 'reasoning_effort',
            name: 'Reasoning effort',
            category: 'thought_level',
            type: 'select',
            currentValue: globalThis.__cfg.reasoning_effort,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
          {
            id: 'fast-mode',
            name: 'Fast mode',
            category: 'speed',
            type: 'select',
            currentValue: globalThis.__cfg['fast-mode'],
            options: [
              { value: 'off', name: 'Off' },
              { value: 'on', name: 'On' },
            ],
          },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/set_mode') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {},
    });
    return;
  }

  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    const blocks = Array.isArray(msg.params.prompt) ? msg.params.prompt : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
    const images = blocks.filter((b) => b.type === 'image');
    const imgSummary = images
      .map((img) => img.mimeType + ':' + Buffer.from(img.data, 'base64').length)
      .join(',');

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'I will check the paper directory first.' },
        },
      },
    });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Checking paper directory...' },
        },
      },
    });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc_list',
          title: 'List paper directory',
          kind: 'read',
          status: 'in_progress',
        },
      },
    });

    let permOutcome = 'not_needed';
    if (text.includes('NEED_PERMISSION')) {
      const reqId = nextReqId++;
      const permPromise = new Promise((resolve) => pendingClientReqs.set(reqId, resolve));
      send({
        jsonrpc: '2.0',
        id: reqId,
        method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { toolCallId: 'tc_perm', title: 'Run verification command', rawInput: { cmd: 'ls' } },
          options: [
            { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      });
      const res = await permPromise;
      permOutcome = res?.outcome?.outcome === 'selected' ? res.outcome.optionId : 'cancelled';
    }

    const files = fs.readdirSync(process.cwd()).filter((f) => f.endsWith('.pdf'));

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc_list',
          status: 'completed',
          rawOutput: files,
        },
      },
    });

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text:
              'PDFs: ' +
              files.join(', ') +
              ' | perm=' +
              permOutcome +
              ' | imgs=' +
              images.length +
              (imgSummary ? '(' + imgSummary + ')' : '') +
              ' | echo=' +
              text,
          },
        },
      },
    });

    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: 'end_turn' },
    });
  }
});
`;

describe('M2 ACP Chat Subsystem', () => {
  let tmpRoot: string;
  let dataDir: string;
  let samplePdfPath: string;
  let mockAgentPath: string;
  let ctx: PrincipiaAppContext;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'principia-m2-test-'));
    dataDir = path.join(tmpRoot, 'library');
    samplePdfPath = path.join(tmpRoot, 'sample.pdf');
    mockAgentPath = path.join(tmpRoot, 'mock-acp-agent.mjs');
    await fs.writeFile(samplePdfPath, makeSamplePdf());
    await fs.writeFile(mockAgentPath, MOCK_ACP_AGENT_JS, 'utf8');
    ctx = await createPrincipiaApp({ dataDir, port: 4198 });
  });

  afterEach(async () => {
    await ctx.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('streams chunks, tool calls, handles permission requests, anchors cwd, and persists local chat threads', async () => {
    // Configure mock agent
    const saveRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/agents',
      payload: {
        defaultAgentId: 'mock',
        agents: [
          {
            id: 'mock',
            name: 'Mock ACP',
            command: process.execPath,
            args: [mockAgentPath],
            env: {},
          },
        ],
      },
    });
    expect(saveRes.statusCode).toBe(200);

    // Test connection endpoint
    const testRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/agents/test',
      payload: {
        id: 'mock',
        name: 'Mock ACP',
        command: process.execPath,
        args: [mockAgentPath],
        env: {},
      },
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json()).toMatchObject({
      ok: true,
      agentName: 'mock-acp-agent',
      agentVersion: '1.0.0',
    });

    // Import paper
    const paper = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: samplePdfPath,
          title: 'Deep Residual Learning',
          authors: ['Kaiming He'],
          publishedDate: '2015-12-10',
        },
      })
    ).json();

    // Create two isolated chats (+ New Chat)
    const chat1 = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/papers/${paper.id}/chats`,
        payload: { agentId: 'mock' },
      })
    ).json();
    const chat2 = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/papers/${paper.id}/chats`,
        payload: { agentId: 'mock' },
      })
    ).json();
    expect(chat1.id).not.toBe(chat2.id);

    // Subscribe to chat1 events directly via AcpManager (same pipeline WS uses)
    const events: WsServerEvent[] = [];
    const unsubscribe = await ctx.acpManager.subscribe(chat1.id, (ev) => {
      events.push(ev);
      if (ev.type === 'permission_request') {
        void ctx.acpManager.handleClientEvent(chat1.id, {
          type: 'permission_response',
          requestId: ev.requestId,
          optionId: 'allow_once',
        });
      }
    });

    // Update model, reasoning_effort, fast-mode, and mode via standard ACP session config events
    await ctx.acpManager.handleClientEvent(chat1.id, {
      type: 'set_config_option',
      configId: 'model',
      value: 'gpt-6.2-astra',
      valueType: 'select',
    });
    await ctx.acpManager.handleClientEvent(chat1.id, {
      type: 'set_config_option',
      configId: 'reasoning_effort',
      value: 'high',
      valueType: 'select',
    });
    await ctx.acpManager.handleClientEvent(chat1.id, {
      type: 'set_config_option',
      configId: 'fast-mode',
      value: 'on',
      valueType: 'select',
    });
    await ctx.acpManager.handleClientEvent(chat1.id, {
      type: 'set_mode',
      modeId: 'read-only',
    });

    // Send verbatim prompt triggering permission request
    await ctx.acpManager.handleClientEvent(chat1.id, {
      type: 'prompt',
      text: 'NEED_PERMISSION what pdf is here?',
    });
    unsubscribe();

    const configEvents = events.filter(
      (e): e is Extract<WsServerEvent, { type: 'session_config' }> => e.type === 'session_config',
    );
    expect(configEvents.length).toBeGreaterThanOrEqual(4);
    const lastCfg = configEvents[configEvents.length - 1];
    expect(lastCfg.configOptions.find((o) => o.id === 'model')?.currentValue).toBe('gpt-6.2-astra');
    expect(lastCfg.configOptions.find((o) => o.id === 'reasoning_effort')?.currentValue).toBe('high');
    expect(lastCfg.configOptions.find((o) => o.id === 'fast-mode')?.currentValue).toBe('on');
    expect(lastCfg.modes?.currentModeId).toBe('read-only');

    expect(events.some((e) => e.type === 'thought_chunk')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call')).toBe(true);
    expect(events.some((e) => e.type === 'permission_request')).toBe(true);
    expect(events.some((e) => e.type === 'turn_complete')).toBe(true);

    // Verify local chat transcript saved with exact PDF filename, configSelections & verbatim echo
    const savedChatRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers/${paper.id}/chats/${chat1.id}`,
    });
    const savedChat = savedChatRes.json();
    expect(savedChat.configSelections).toMatchObject({
      model: 'gpt-6.2-astra',
      reasoning_effort: 'high',
      'fast-mode': 'on',
      __mode__: 'read-only',
    });
    expect(savedChat.messages).toHaveLength(2);
    expect(savedChat.messages[0].content).toBe('NEED_PERMISSION what pdf is here?');
    expect(savedChat.messages[1].content).toContain('Deep Residual Learning.pdf');
    expect(savedChat.messages[1].content).toContain('perm=allow_once');
    expect(savedChat.messages[1].thoughts).toContain('Checking paper directory');
    expect(savedChat.messages[1].toolCalls).toHaveLength(1);
    // Verify chronological interleaved parts: narration -> thought -> tool_call -> conclusion
    expect(savedChat.messages[1].parts.map((p: { type: string }) => p.type)).toEqual([
      'text',
      'thought',
      'tool_call',
      'text',
    ]);
    expect(savedChat.messages[1].parts[0].text).toBe('I will check the paper directory first.');
    expect(savedChat.messages[1].parts[3].text).toContain('Deep Residual Learning.pdf');

    // Verify chat2 remained isolated & empty, and autoConnect=false stays idle without spawning
    const savedChat2 = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/papers/${paper.id}/chats/${chat2.id}`,
      })
    ).json();
    expect(savedChat2.messages).toHaveLength(0);

    const idleEvents: WsServerEvent[] = [];
    const unsubIdle = await ctx.acpManager.subscribe(
      chat2.id,
      (ev) => idleEvents.push(ev),
      { autoConnect: false },
    );
    await new Promise((r) => setTimeout(r, 80));
    unsubIdle();
    expect(idleEvents).toHaveLength(1);
    expect(idleEvents[0]).toMatchObject({ type: 'status', state: 'idle' });
  });

  it('uploads pasted images, serves them safely, forwards ACP ImageContent blocks, and cleans up on chat delete', async () => {
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/agents',
      payload: {
        defaultAgentId: 'mock',
        agents: [
          {
            id: 'mock',
            name: 'Mock ACP',
            command: process.execPath,
            args: [mockAgentPath],
            env: {},
          },
        ],
      },
    });

    const paper = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/papers/import-local',
        payload: {
          sourcePath: samplePdfPath,
          title: 'Attention Is All You Need',
          authors: ['Ashish Vaswani'],
          publishedDate: '2017-06-12',
        },
      })
    ).json();

    const chat = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/papers/${paper.id}/chats`,
        payload: { agentId: 'mock' },
      })
    ).json();

    // Valid minimal 1x1 PNG buffer
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );

    const buildMultipart = (filename: string, contentType: string, body: Buffer) => {
      const boundary = '----PrincipiaTestBoundary7MA4YWxkTrZu0gW';
      const head = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
        'utf8',
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      return {
        payload: Buffer.concat([head, body, tail]),
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      };
    };

    // 1. Reject spoofed non-image (SVG disguised as PNG)
    const badUpload = buildMultipart(
      'evil.png',
      'image/png',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'),
    );
    const badRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/papers/${paper.id}/chats/${chat.id}/attachments`,
      headers: badUpload.headers,
      payload: badUpload.payload,
    });
    expect(badRes.statusCode).toBe(400);

    // 2. Upload valid PNG screenshot
    const goodUpload = buildMultipart('figure-4.png', 'image/png', pngBytes);
    const upRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/papers/${paper.id}/chats/${chat.id}/attachments`,
      headers: goodUpload.headers,
      payload: goodUpload.payload,
    });
    expect(upRes.statusCode).toBe(201);
    const att = upRes.json();
    expect(att).toMatchObject({
      kind: 'image',
      mimeType: 'image/png',
      filename: 'figure-4.png',
      size: pngBytes.length,
    });
    expect(att.id).toMatch(/^att_/);

    // 3. Fetch uploaded image back and verify headers + bytes
    const getAttRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers/${paper.id}/chats/${chat.id}/attachments/${att.id}`,
    });
    expect(getAttRes.statusCode).toBe(200);
    expect(getAttRes.headers['content-type']).toBe('image/png');
    expect(getAttRes.headers['x-content-type-options']).toBe('nosniff');
    expect(getAttRes.rawPayload.equals(pngBytes)).toBe(true);

    // 4. Send image-only prompt first (verifies auto-title = "[Image]" & ACP ImageContent delivery)
    const events: WsServerEvent[] = [];
    const unsubscribe = await ctx.acpManager.subscribe(chat.id, (ev) => events.push(ev));
    await ctx.acpManager.handleClientEvent(chat.id, {
      type: 'prompt',
      text: '',
      attachmentIds: [att.id],
    });
    await ctx.acpManager.handleClientEvent(chat.id, {
      type: 'prompt',
      text: 'Explain this equation',
      attachmentIds: [att.id],
    });
    unsubscribe();

    const cfgEvents = events.filter(
      (e): e is Extract<WsServerEvent, { type: 'session_config' }> => e.type === 'session_config',
    );
    expect(cfgEvents.some((e) => e.supportsImages === true)).toBe(true);

    const savedChat = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/papers/${paper.id}/chats/${chat.id}`,
      })
    ).json();
    expect(savedChat.title).toBe('[Image]');
    expect(savedChat.messages).toHaveLength(4);
    expect(savedChat.messages[0].attachments).toEqual([att]);
    expect(savedChat.messages[1].content).toContain(`imgs=1(image/png:${pngBytes.length})`);
    expect(savedChat.messages[2].content).toBe('Explain this equation');
    expect(savedChat.messages[2].attachments).toEqual([att]);
    expect(savedChat.messages[3].content).toContain(`imgs=1(image/png:${pngBytes.length})`);
    expect(savedChat.messages[3].content).toContain('echo=Explain this equation');

    // Verify raw persisted JSON stays lightweight (does NOT embed base64 image data)
    const rawChatJson = await fs.readFile(
      path.join(dataDir, '.local', 'chats', paper.id, `${chat.id}.json`),
      'utf8',
    );
    expect(rawChatJson).not.toContain(pngBytes.toString('base64'));

    // 5. Deleting the chat also removes its attachment directory
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/papers/${paper.id}/chats/${chat.id}`,
    });
    expect(delRes.statusCode).toBe(204);

    const afterDelGet = await ctx.app.inject({
      method: 'GET',
      url: `/api/papers/${paper.id}/chats/${chat.id}/attachments/${att.id}`,
    });
    expect(afterDelGet.statusCode).toBe(404);
  });
});
