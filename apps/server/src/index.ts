import { createPrincipiaApp } from './app.js';

async function main() {
  const ctx = await createPrincipiaApp({ logger: false });

  const shutdown = async (signal: string) => {
    console.log(`\n[Principia] Received ${signal}, shutting down cleanly...`);
    try {
      await ctx.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await ctx.app.listen({ host: ctx.config.host, port: ctx.config.port });
  console.log(`[Principia] Server listening on http://${ctx.config.host}:${ctx.config.port}`);
  console.log(`[Principia] Data directory: ${ctx.config.dataDir}`);
}

main().catch((err) => {
  console.error('[Principia] Fatal startup error:', err);
  process.exit(1);
});
