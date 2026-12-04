import type { FastifyInstance } from 'fastify';
import { AgentConfigSchema, AgentsFileSchema } from '@principia/shared';
import type { FsStore } from '../store/fs-store.js';
import type { AcpManager } from '../services/acp-manager.js';
import { HttpError } from '../services/library-service.js';

export function registerAgentRoutes(
  app: FastifyInstance,
  fsStore: FsStore,
  acpManager: AcpManager,
): void {
  app.get('/api/agents', async () => {
    return fsStore.readAgentsConfig();
  });

  app.put('/api/agents', async (req) => {
    const parsed = AgentsFileSchema.parse(req.body);
    if (parsed.agents.length === 0) {
      throw new HttpError(400, 'At least one ACP agent must be configured.');
    }
    const ids = new Set(parsed.agents.map((a) => a.id));
    if (ids.size !== parsed.agents.length) {
      throw new HttpError(400, 'Agent IDs must be unique.');
    }
    if (!ids.has(parsed.defaultAgentId)) {
      parsed.defaultAgentId = parsed.agents[0].id;
    }
    await fsStore.writeAgentsConfig(parsed);
    await acpManager.disposeIdleRuntimes();
    return parsed;
  });

  app.post('/api/agents/test', async (req) => {
    const agent = AgentConfigSchema.parse(req.body);
    return acpManager.testAgent(agent);
  });
}
