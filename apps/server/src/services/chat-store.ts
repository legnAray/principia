import fs from 'node:fs/promises';
import path from 'node:path';
import { ulid } from 'ulid';
import {
  ChatAttachmentSchema,
  ChatRecordSchema,
  type ChatAttachment,
  type ChatRecord,
  type ChatSummary,
} from '@principia/shared';
import type { ServerConfig } from '../config.js';
import { assertSafeId, atomicWriteFile, atomicWriteJson } from '../store/fs-store.js';

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 8;

export type SupportedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

const MIME_TO_EXT: Record<SupportedImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function detectImageMimeType(buf: Buffer): SupportedImageMimeType | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6) {
    const sig = buf.subarray(0, 6).toString('ascii');
    if (sig === 'GIF87a' || sig === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function sanitizeAttachmentFilename(
  raw: string | undefined,
  mimeType: SupportedImageMimeType,
): string {
  const base = path
    .basename(raw ?? '')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_')
    .trim();
  if (base && base !== '.' && base !== '..') {
    return base.slice(0, 120);
  }
  return `pasted-image.${MIME_TO_EXT[mimeType]}`;
}

export class ChatStore {
  private readonly chatPaperMap = new Map<string, string>();

  constructor(private readonly config: ServerConfig) {}

  private getPaperChatsDir(paperId: string): string {
    assertSafeId(paperId, 'paperId');
    return path.join(this.config.chatsDir, paperId);
  }

  private getChatPath(paperId: string, chatId: string): string {
    assertSafeId(paperId, 'paperId');
    assertSafeId(chatId, 'chatId');
    return path.join(this.config.chatsDir, paperId, `${chatId}.json`);
  }

  private getChatAttachmentsDir(paperId: string, chatId: string): string {
    assertSafeId(paperId, 'paperId');
    assertSafeId(chatId, 'chatId');
    return path.join(this.config.chatsDir, paperId, `${chatId}.attachments`);
  }

  private getAttachmentPaths(paperId: string, chatId: string, attachmentId: string): {
    metaPath: string;
    dataPath: string;
  } {
    assertSafeId(attachmentId, 'attachmentId');
    const dir = this.getChatAttachmentsDir(paperId, chatId);
    return {
      metaPath: path.join(dir, `${attachmentId}.json`),
      dataPath: path.join(dir, `${attachmentId}.bin`),
    };
  }

  async listChats(paperId: string): Promise<ChatSummary[]> {
    const dir = this.getPaperChatsDir(paperId);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }

    const summaries: ChatSummary[] = [];
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      const chatId = file.slice(0, -5);
      try {
        const record = await this.getChat(paperId, chatId);
        if (record) {
          this.chatPaperMap.set(record.id, paperId);
          summaries.push({
            id: record.id,
            paperId: record.paperId,
            title: record.title,
            agentId: record.agentId,
            acpSessionId: record.acpSessionId,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            messageCount: record.messages.length,
          });
        }
      } catch {
        // skip corrupt chat record
      }
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  async getChat(paperId: string, chatId: string): Promise<ChatRecord | null> {
    try {
      const raw = await fs.readFile(this.getChatPath(paperId, chatId), 'utf8');
      const parsed = ChatRecordSchema.parse(JSON.parse(raw));
      // Older transcripts predate proposal IDs. Each message has a ULID
      // and at most eight proposals, so reserve the last digit for its slot.
      for (const msg of parsed.messages) {
        if (!/^msg_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(msg.id)) continue;
        msg.noteProposals?.forEach((proposal, slot) => {
          proposal.id ??= msg.id.slice(4, -1) + slot;
        });
      }
      this.chatPaperMap.set(parsed.id, paperId);
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async findChatById(chatId: string): Promise<ChatRecord | null> {
    assertSafeId(chatId, 'chatId');
    const cachedPaperId = this.chatPaperMap.get(chatId);
    if (cachedPaperId) {
      const found = await this.getChat(cachedPaperId, chatId);
      if (found) return found;
      this.chatPaperMap.delete(chatId);
    }

    let paperDirs: string[];
    try {
      paperDirs = await fs.readdir(this.config.chatsDir);
    } catch {
      return null;
    }

    for (const paperId of paperDirs) {
      const found = await this.getChat(paperId, chatId).catch(() => null);
      if (found) {
        this.chatPaperMap.set(chatId, paperId);
        return found;
      }
    }
    return null;
  }

  async createChat(paperId: string, agentId: string): Promise<ChatRecord> {
    assertSafeId(paperId, 'paperId');
    const now = new Date().toISOString();
    const record: ChatRecord = {
      id: `chat_${ulid()}`,
      paperId,
      title: 'New Chat',
      agentId,
      acpSessionId: null,
      configSelections: {},
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    await this.saveChat(record);
    return record;
  }

  async saveChat(record: ChatRecord): Promise<void> {
    const validated = ChatRecordSchema.parse(record);
    this.chatPaperMap.set(validated.id, validated.paperId);
    await atomicWriteJson(this.getChatPath(validated.paperId, validated.id), validated);
  }

  async deleteChat(paperId: string, chatId: string): Promise<boolean> {
    this.chatPaperMap.delete(chatId);
    await fs.rm(this.getChatAttachmentsDir(paperId, chatId), { recursive: true, force: true }).catch(() => {});
    try {
      await fs.rm(this.getChatPath(paperId, chatId), { force: false });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      throw err;
    }
  }

  async saveAttachment(
    paperId: string,
    chatId: string,
    input: {
      mimeType: SupportedImageMimeType;
      filename?: string;
      data: Buffer;
    },
  ): Promise<ChatAttachment> {
    const id = `att_${ulid()}`;
    const meta: ChatAttachment = ChatAttachmentSchema.parse({
      id,
      kind: 'image',
      mimeType: input.mimeType,
      filename: sanitizeAttachmentFilename(input.filename, input.mimeType),
      size: input.data.length,
    });
    const { metaPath, dataPath } = this.getAttachmentPaths(paperId, chatId, id);
    await atomicWriteFile(dataPath, input.data);
    await atomicWriteJson(metaPath, meta);
    return meta;
  }

  async readAttachment(
    paperId: string,
    chatId: string,
    attachmentId: string,
  ): Promise<{ meta: ChatAttachment; data: Buffer } | null> {
    const { metaPath, dataPath } = this.getAttachmentPaths(paperId, chatId, attachmentId);
    try {
      const [rawMeta, data] = await Promise.all([
        fs.readFile(metaPath, 'utf8'),
        fs.readFile(dataPath),
      ]);
      const meta = ChatAttachmentSchema.parse(JSON.parse(rawMeta));
      return { meta, data };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async deleteAttachment(
    paperId: string,
    chatId: string,
    attachmentId: string,
  ): Promise<boolean> {
    const { metaPath, dataPath } = this.getAttachmentPaths(paperId, chatId, attachmentId);
    let existed = false;
    for (const p of [metaPath, dataPath]) {
      try {
        await fs.rm(p, { force: false });
        existed = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }
    }
    return existed;
  }
}
