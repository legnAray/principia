import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { ZodError } from 'zod';
import { PRINCIPIA_VERSION } from '@principia/shared';
import {
  constantTimeTokenEquals,
  ensureOrCreateServerToken,
  resolveConfig,
  type ServerConfig,
} from './config.js';
import { FsStore } from './store/fs-store.js';
import { PaperNotes } from './store/paper-notes.js';
import { registerNoteRoutes } from './routes/notes.js';
import { SqliteIndex } from './store/sqlite-index.js';
import { HttpError, LibraryService } from './services/library-service.js';
import { ArxivService } from './services/arxiv.js';
import { ChatStore } from './services/chat-store.js';
import { ChatNoteTools } from './services/chat-note-tools.js';
import { AcpManager } from './services/acp-manager.js';
import { GDriveSyncService, type DriveTransport } from './services/gdrive-sync.js';
import { registerPaperRoutes } from './routes/papers.js';
import { registerTaxonomyRoutes } from './routes/taxonomy.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerChatRoutes } from './routes/chats.js';
import { registerSyncRoutes } from './routes/sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PrincipiaAppContext {
  app: FastifyInstance;
  config: ServerConfig;
  token: string;
  fsStore: FsStore;
  index: SqliteIndex;
  library: LibraryService;
  arxivService: ArxivService;
  chatStore: ChatStore;
  acpManager: AcpManager;
  syncService: GDriveSyncService;
  close: () => Promise<void>;
}

function isAllowedOrigin(origin: string | undefined, serverPort: number): boolean {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (
    origin === `http://127.0.0.1:${serverPort}` ||
    origin === `http://localhost:${serverPort}` ||
    origin === 'http://127.0.0.1:5177' ||
    origin === 'http://localhost:5177'
  ) {
    return true;
  }
  return false;
}

function isLocalUiOrigin(origin: string | undefined, serverPort: number): boolean {
  if (!origin) return true;
  return (
    origin === `http://127.0.0.1:${serverPort}` ||
    origin === `http://localhost:${serverPort}` ||
    origin === 'http://127.0.0.1:5177' ||
    origin === 'http://localhost:5177'
  );
}

export async function createPrincipiaApp(options?: {
  dataDir?: string;
  port?: number;
  logger?: boolean;
  arxivFetch?: typeof fetch;
  driveTransportFactory?: () => Promise<DriveTransport>;
  syncRetryBaseDelayMs?: number;
}): Promise<PrincipiaAppContext> {
  const config = resolveConfig(options);
  const fsStore = new FsStore(config);
  await fsStore.ensureDataLayout();
  const token = await ensureOrCreateServerToken(config.tokenPath);

  const index = new SqliteIndex(config.indexPath);
  await index.rebuildFromDisk(fsStore);

  const notes = new PaperNotes(fsStore, index);
  const library = new LibraryService(fsStore, index, notes);
  const arxivService = new ArxivService(fsStore, index, options?.arxivFetch ?? fetch);
  const chatStore = new ChatStore(config);
  const noteTools = new ChatNoteTools(notes);
  const acpManager = new AcpManager(fsStore, chatStore, noteTools);
  const syncService = new GDriveSyncService(fsStore, index, notes, {
    transportFactory: options?.driveTransportFactory,
    retryBaseDelayMs: options?.syncRetryBaseDelayMs,
  });

  const app = Fastify({
    logger: options?.logger ?? false,
    bodyLimit: 10 * 1024 * 1024,
  });

  await app.register(fastifyCors, {
    origin: (origin, cb) => {
      if (isAllowedOrigin(origin, config.port)) {
        cb(null, true);
      } else {
        cb(new Error('Origin not allowed by Principia CORS policy'), false);
      }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Principia-Token', 'Idempotency-Key'],
  });

  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 200 * 1024 * 1024, // 200MB max PDF upload
      files: 1,
    },
  });

  await app.register(fastifyWebsocket);

  // Security guard: extension or non-local origins MUST supply valid X-Principia-Token
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    const suppliedToken = req.headers['x-principia-token'];
    const tokenStr = Array.isArray(suppliedToken) ? suppliedToken[0] : suppliedToken;

    if (req.url === '/api/health') {
      return;
    }

    if (origin && !isLocalUiOrigin(origin, config.port)) {
      if (!tokenStr || !constantTimeTokenEquals(token, tokenStr)) {
        return reply.code(401).send({
          error: 'Unauthorized: missing or invalid X-Principia-Token header.',
          code: 'INVALID_TOKEN',
        });
      }
    }
  });

  // Unified error handler
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({
        error: err.message,
        code: err.code,
        details: err.details,
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'Validation error',
        code: 'VALIDATION_ERROR',
        details: err.issues,
      });
    }
    const statusCode =
      typeof (err as { statusCode?: number }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    const message = err instanceof Error ? err.message : String(err);
    return reply.code(statusCode).send({ error: message });
  });

  // Core health, auth verify, and settings info routes
  app.get('/api/health', async () => ({
    ok: true,
    version: PRINCIPIA_VERSION,
    dataDir: config.dataDir,
  }));

  app.get('/api/auth/verify', async (req, reply) => {
    const supplied = req.headers['x-principia-token'];
    const tokenStr = Array.isArray(supplied) ? supplied[0] : supplied;
    if (!tokenStr || !constantTimeTokenEquals(token, tokenStr)) {
      return reply.code(401).send({ ok: false, error: 'Invalid X-Principia-Token' });
    }
    return { ok: true, version: PRINCIPIA_VERSION };
  });

  app.get('/api/settings/info', async (req, reply) => {
    // Only expose local API token to local web UI origins (not extensions without token)
    const origin = req.headers.origin;
    if (origin && !isLocalUiOrigin(origin, config.port)) {
      return reply.code(403).send({ error: 'Forbidden' });
    }
    const counts = index.countActivePapers();
    return {
      version: PRINCIPIA_VERSION,
      dataDir: config.dataDir,
      port: config.port,
      paperCount: counts.total,
      unfiledCount: counts.unfiled,
      apiToken: token,
    };
  });

  app.post('/api/index/rebuild', async () => {
    const stats = await library.rebuildIndex();
    return { ok: true, ...stats };
  });

  registerPaperRoutes(app, library, arxivService);
  registerNoteRoutes(app, notes);
  noteTools.register(app);
  registerTaxonomyRoutes(app, library);
  registerAgentRoutes(app, fsStore, acpManager);
  registerChatRoutes(app, fsStore, library, chatStore, acpManager);
  registerSyncRoutes(app, syncService);

  // Serve built web SPA if present (production single-process mode)
  const webDistDir = path.resolve(__dirname, '../../web/dist');
  if (fsSync.existsSync(path.join(webDistDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api/') ||
        req.url === '/api' ||
        req.url.startsWith('/pdfjs/') ||
        req.url.startsWith('/assets/')
      ) {
        return reply.code(404).send({ error: `Not found: ${req.url}` });
      }
      return reply.sendFile('index.html');
    });
  }

  const close = async () => {
    await acpManager.shutdownAll();
    await app.close();
    index.close();
  };

  return {
    app,
    config,
    token,
    fsStore,
    index,
    library,
    arxivService,
    chatStore,
    acpManager,
    syncService,
    close,
  };
}
