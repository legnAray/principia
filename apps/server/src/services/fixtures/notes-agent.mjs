// ACP fixture with a real MCP client. Never invokes a provider.
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const send = (data) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
let client;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  try {
    if (method === 'initialize') {
      send({
        id,
        result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } },
      });
    } else if (method === 'session/new') {
      const server = params.mcpServers.find((item) => item.name === 'principia_notes');
      client = new Client({ name: 'note-test', version: '1.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: {
            headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
          },
        }),
      );
      const { tools } = await client.listTools();
      if (tools.length !== 3) throw new Error('Expected three tools');
      send({ id, result: { sessionId: 'note-session' } });
    } else if (method === 'session/prompt') {
      const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        if (result.isError) throw new Error(result.content[0].text);
        return JSON.parse(result.content[0].text);
      };
      const { currentRevision, currentPage, notes } = await call('list_notes');
      const prompt = params.prompt[0].text;
      const revision = currentRevision ?? notes[0]?.revision;
      let text = 'A compact answer with $x^2$ and **bold text**.';
      if (prompt.startsWith('propose')) {
        const original = await call('read_note', { revision });
        await call('propose_note_change', {
          action: 'append',
          revision,
          text: '## Further reading\n\nCompare $x^2$ and $x^3$.',
        });
        text = 'Proposed a change for ' + original.text.split('\n')[0] + ' on page ' + currentPage;
      }
      if (prompt.startsWith('check scope ')) {
        const other = prompt.split(' ').at(-1);
        const read = await client.callTool({ name: 'read_note', arguments: { revision: other } });
        const edit = await client.callTool({
          name: 'propose_note_change',
          arguments: { revision: other, action: 'delete' },
        });
        if (!read.isError || !edit.isError || notes.some((n) => n.revision === other))
          throw new Error('Foreign note was accessible');
        text = 'Foreign note blocked';
      }
      if (prompt.startsWith('echo')) text = prompt;
      if (prompt.startsWith('create')) {
        await call('propose_note_change', {
          action: 'create',
          text: '# New idea\n\nTry an ablation.',
          page: currentPage,
        });
      }
      send({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      });
      send({ id, result: { stopReason: 'end_turn' } });
    }
  } catch (err) {
    send({ id, error: { code: -32603, message: err.message } });
  }
}
