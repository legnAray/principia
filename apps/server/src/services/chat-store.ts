import fs from 'node:fs/promises';
import path from 'node:path';
import { ulid } from 'ulid';
import {
  ChatRecordSchema,
  type ChatRecord,
  type ChatSummary,
} from '@principia/shared';
import type { ServerConfig } from '../config.js';
import { assertSafeId, atomicWriteJson } from '../store/fs-store.js';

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
    try {
      await fs.rm(this.getChatPath(paperId, chatId), { force: false });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
      throw err;
    }
  }
}
