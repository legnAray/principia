import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GDriveSyncService } from '../services/gdrive-sync.js';

const SaveConfigSchema = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
});

export function registerSyncRoutes(
  app: FastifyInstance,
  syncService: GDriveSyncService,
): void {
  app.get('/api/sync/status', async () => {
    return syncService.getStatus();
  });

  app.put('/api/sync/config', async (req) => {
    const body = SaveConfigSchema.parse(req.body);
    return syncService.saveCredentials(body.clientId, body.clientSecret);
  });

  app.post('/api/sync/auth/start', async () => {
    return syncService.startAuth();
  });

  app.get('/api/sync/auth/callback', async (req, reply) => {
    const query = req.query as { code?: string; state?: string; error?: string };
    if (query.error) {
      return reply.redirect(`/settings?sync=error&reason=${encodeURIComponent(query.error)}`);
    }
    if (!query.code || !query.state) {
      return reply.redirect('/settings?sync=error&reason=missing_code_or_state');
    }
    try {
      await syncService.handleAuthCallback(query.code, query.state);
      return reply.redirect('/settings?sync=connected');
    } catch (err) {
      const reason = encodeURIComponent((err as Error).message);
      return reply.redirect(`/settings?sync=error&reason=${reason}`);
    }
  });

  app.post('/api/sync/disconnect', async () => {
    return syncService.disconnect();
  });

  app.post('/api/sync/run', async () => {
    return syncService.runSync();
  });
}
