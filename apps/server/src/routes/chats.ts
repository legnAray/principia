import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WsClientEvent } from '@principia/shared';
import type { FsStore } from '../store/fs-store.js';
import type { LibraryService } from '../services/library-service.js';
import { HttpError } from '../services/library-service.js';
import {
  detectImageMimeType,
  MAX_CHAT_ATTACHMENT_BYTES,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  type ChatStore,
} from '../services/chat-store.js';
import type { AcpManager } from '../services/acp-manager.js';

const CreateChatBodySchema = z.object({
  agentId: z.string().min(1).optional(),
});

const WsClientEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connect') }),
  z.object({
    type: z.literal('prompt'),
    text: z.string(),
    noteRevision: z.string().ulid().optional(),
    page: z.number().int().positive().optional(),
    attachmentIds: z.array(z.string().min(1)).max(MAX_CHAT_ATTACHMENTS_PER_MESSAGE).optional(),
  }),
  z.object({ type: z.literal('cancel') }),
  z.object({
    type: z.literal('permission_response'),
    requestId: z.string().min(1),
    optionId: z.string().optional(),
    cancelled: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('set_config_option'),
    configId: z.string().min(1),
    value: z.union([z.string(), z.boolean()]),
    valueType: z.enum(['select', 'boolean']).optional(),
  }),
  z.object({
    type: z.literal('set_mode'),
    modeId: z.string().min(1),
  }),
]);

export function registerChatRoutes(
  app: FastifyInstance,
  fsStore: FsStore,
  library: LibraryService,
  chatStore: ChatStore,
  acpManager: AcpManager,
): void {
  app.get<{ Params: { id: string } }>('/api/papers/:id/chats', async (req) => {
    await library.getPaperDetail(req.params.id);
    const chats = await chatStore.listChats(req.params.id);
    return { chats };
  });

  app.post<{ Params: { id: string } }>('/api/papers/:id/chats', async (req, reply) => {
    await library.getPaperDetail(req.params.id);
    const body = CreateChatBodySchema.parse(req.body ?? {});
    const agentsFile = await fsStore.readAgentsConfig();
    const agentId = body.agentId ?? agentsFile.defaultAgentId;
    if (!agentsFile.agents.some((a) => a.id === agentId)) {
      throw new HttpError(400, `Unknown ACP agent "${agentId}".`);
    }
    const record = await chatStore.createChat(req.params.id, agentId);
    return reply.code(201).send(record);
  });

  app.get<{ Params: { id: string; chatId: string } }>(
    '/api/papers/:id/chats/:chatId',
    async (req) => {
      const record = await chatStore.getChat(req.params.id, req.params.chatId);
      if (!record) {
        throw new HttpError(404, `Chat "${req.params.chatId}" not found.`);
      }
      return record;
    },
  );

  app.delete<{ Params: { id: string; chatId: string } }>(
    '/api/papers/:id/chats/:chatId',
    async (req, reply) => {
      await acpManager.disposeRuntime(req.params.chatId);
      const deleted = await chatStore.deleteChat(req.params.id, req.params.chatId);
      if (!deleted) {
        throw new HttpError(404, `Chat "${req.params.chatId}" not found.`);
      }
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string; chatId: string } }>(
    '/api/papers/:id/chats/:chatId/attachments',
    async (req, reply) => {
      const chat = await chatStore.getChat(req.params.id, req.params.chatId);
      if (!chat) {
        throw new HttpError(404, `Chat "${req.params.chatId}" not found.`);
      }
      if (!req.isMultipart()) {
        throw new HttpError(400, 'Expected multipart/form-data image upload.');
      }

      let part;
      try {
        part = await req.file({
          limits: {
            fileSize: MAX_CHAT_ATTACHMENT_BYTES,
            files: 1,
          },
        });
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') {
          throw new HttpError(413, 'Image exceeds the 10 MB size limit.');
        }
        throw err;
      }

      if (!part) {
        throw new HttpError(400, 'Missing image file in multipart upload.');
      }

      let data: Buffer;
      try {
        data = await part.toBuffer();
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') {
          throw new HttpError(413, 'Image exceeds the 10 MB size limit.');
        }
        throw err;
      }

      if (data.length === 0) {
        throw new HttpError(400, 'Uploaded image is empty.');
      }
      if (data.length > MAX_CHAT_ATTACHMENT_BYTES) {
        throw new HttpError(413, 'Image exceeds the 10 MB size limit.');
      }

      const detectedMime = detectImageMimeType(data);
      if (!detectedMime) {
        throw new HttpError(
          400,
          'Unsupported image format. Please paste or upload PNG, JPEG, WebP, or GIF.',
        );
      }

      const attachment = await chatStore.saveAttachment(req.params.id, req.params.chatId, {
        mimeType: detectedMime,
        filename: part.filename,
        data,
      });
      return reply.code(201).send(attachment);
    },
  );

  app.get<{ Params: { id: string; chatId: string; attachmentId: string } }>(
    '/api/papers/:id/chats/:chatId/attachments/:attachmentId',
    async (req, reply) => {
      const loaded = await chatStore.readAttachment(
        req.params.id,
        req.params.chatId,
        req.params.attachmentId,
      );
      if (!loaded) {
        throw new HttpError(404, `Attachment "${req.params.attachmentId}" not found.`);
      }
      reply.header('Content-Type', loaded.meta.mimeType);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'private, max-age=31536000, immutable');
      return reply.send(loaded.data);
    },
  );

  app.delete<{ Params: { id: string; chatId: string; attachmentId: string } }>(
    '/api/papers/:id/chats/:chatId/attachments/:attachmentId',
    async (req, reply) => {
      await chatStore.deleteAttachment(
        req.params.id,
        req.params.chatId,
        req.params.attachmentId,
      );
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { chatId: string }; Querystring: { autoConnect?: string } }>(
    '/api/chats/:chatId/ws',
    { websocket: true },
    (socket, req) => {
      const { chatId } = req.params;
      const autoConnect = req.query?.autoConnect !== 'false';
      let unsubscribe: (() => void) | null = null;

      const safeSend = (payload: unknown) => {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify(payload));
        }
      };

      void acpManager
        .subscribe(chatId, (event) => safeSend(event), { autoConnect })
        .then((unsub) => {
          unsubscribe = unsub;
        })
        .catch((err) => {
          safeSend({ type: 'error', message: (err as Error).message });
          socket.close(1011, 'Subscription failed');
        });

      socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
        try {
          const text = Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : Array.isArray(raw)
              ? Buffer.concat(raw).toString('utf8')
              : Buffer.from(raw).toString('utf8');
          const parsed = WsClientEventSchema.parse(JSON.parse(text)) as WsClientEvent;
          void acpManager.handleClientEvent(chatId, parsed).catch((err) => {
            safeSend({ type: 'error', message: (err as Error).message });
          });
        } catch (err) {
          safeSend({ type: 'error', message: `Invalid message: ${(err as Error).message}` });
        }
      });

      socket.on('close', () => {
        unsubscribe?.();
      });
    },
  );
}
