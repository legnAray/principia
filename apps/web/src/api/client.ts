import type {
  AgentConfig,
  AgentsFile,
  ChatAttachment,
  ChatRecord,
  ChatSummary,
  Folder,
  ImportArxivRequest,
  ImportLocalJsonRequest,
  NoteInput,
  NoteSearchHit,
  NoteHistoryEntry,
  PaperNote,
  PaperDetail,
  PaperMeta,
  ReadStatus,
  SyncReport,
  SyncStatus,
  TagCount,
  UpdateFolderRequest,
  UpdatePaperRequest,
} from '@principia/shared';

export interface NoteSnapshot {
  notes: PaperNote[];
  retired: string[];
}

export interface FolderWithCount extends Folder {
  directCount: number;
  totalCount: number;
}

export interface PaperListResponse {
  papers: PaperMeta[];
  counts: {
    total: number;
    unfiled: number;
    byReadStatus: Record<ReadStatus, number>;
  };
}

export interface SettingsInfo {
  version: string;
  dataDir: string;
  port: number;
  paperCount: number;
  unfiledCount: number;
  apiToken: string;
}

export interface AgentTestResult {
  ok: boolean;
  protocolVersion?: number;
  agentName?: string;
  agentVersion?: string;
  loadSession?: boolean;
  error?: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const obj = parsed as { error?: string; code?: string } | null;
    throw new ApiError(res.status, obj?.error || `Request failed (${res.status})`, obj?.code, parsed);
  }
  return parsed as T;
}

export const api = {
  // Library & Papers
  listPapers(params?: {
    folderId?: string;
    includeSubfolders?: boolean;
    tag?: string;
    readStatus?: ReadStatus;
    q?: string;
    sort?: 'publishedDate' | 'createdAt' | 'title';
    order?: 'asc' | 'desc';
  }): Promise<PaperListResponse> {
    const sp = new URLSearchParams();
    if (params?.folderId) sp.set('folderId', params.folderId);
    if (params?.includeSubfolders !== undefined) {
      sp.set('includeSubfolders', String(params.includeSubfolders));
    }
    if (params?.tag) sp.set('tag', params.tag);
    if (params?.readStatus) sp.set('readStatus', params.readStatus);
    if (params?.q) sp.set('q', params.q);
    if (params?.sort) sp.set('sort', params.sort);
    if (params?.order) sp.set('order', params.order);
    const qs = sp.toString();
    return requestJson<PaperListResponse>(`/api/papers${qs ? `?${qs}` : ''}`);
  },

  getPaper(id: string): Promise<PaperDetail> {
    return requestJson<PaperDetail>(`/api/papers/${encodeURIComponent(id)}`);
  },

  paperPdfUrl(id: string): string {
    return `/api/papers/${encodeURIComponent(id)}/pdf`;
  },

  importLocalByPath(body: ImportLocalJsonRequest): Promise<PaperMeta> {
    return requestJson<PaperMeta>('/api/papers/import-local', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  importLocalByFile(formData: FormData): Promise<PaperMeta> {
    return requestJson<PaperMeta>('/api/papers/import-local', {
      method: 'POST',
      body: formData,
    });
  },

  importArxiv(body: ImportArxivRequest): Promise<PaperMeta> {
    return requestJson<PaperMeta>('/api/papers/import-arxiv', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updatePaper(id: string, patch: UpdatePaperRequest): Promise<PaperMeta> {
    return requestJson<PaperMeta>(`/api/papers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deletePaper(id: string): Promise<void> {
    return requestJson<void>(`/api/papers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  setReadingProgress(id: string, page: number): Promise<{ page: number }> {
    return requestJson<{ page: number }>(`/api/papers/${encodeURIComponent(id)}/progress`, {
      method: 'PUT',
      body: JSON.stringify({ page }),
    });
  },

  recoveredNotes(): Promise<{ papers: { paperId: string; title: string; count: number }[] }> {
    return requestJson('/api/notes/recovered');
  },

  deleteRecoveredNotes(id: string): Promise<void> {
    return requestJson('/api/papers/' + encodeURIComponent(id) + '/notes/recovery', {
      method: 'DELETE',
    });
  },

  searchNotes(q: string): Promise<{hits: NoteSearchHit[]; skipped: number; truncated: boolean}> {
    return requestJson('/api/notes/search?q=' + encodeURIComponent(q));
  },

  clearNoteHistory(id: string): Promise<void> {
    return requestJson('/api/papers/' + encodeURIComponent(id) + '/notes/history',{method:'DELETE'});
  },

  noteHistory(id: string): Promise<{history: NoteHistoryEntry[]}> {
    return requestJson('/api/papers/' + encodeURIComponent(id) + '/notes/history');
  },

  listNotes(id: string): Promise<NoteSnapshot> {
    return requestJson(`/api/papers/${encodeURIComponent(id)}/notes`);
  },

  saveNote(id: string, revision: string | null, input: NoteInput, operationId?: string): Promise<NoteSnapshot & { savedRevision: string }> {
    const url = `/api/papers/${encodeURIComponent(id)}/notes`;
    return requestJson(revision ? `${url}/${encodeURIComponent(revision)}` : url, {
      method: revision ? 'PUT' : 'POST',
      headers: operationId ? { 'Idempotency-Key': operationId } : undefined,
      body: JSON.stringify(input),
    });
  },

  deleteNote(id: string, revision: string, operationId?: string): Promise<NoteSnapshot> {
    return requestJson(`/api/papers/${encodeURIComponent(id)}/notes/${encodeURIComponent(revision)}`, {
      method: 'DELETE',
      headers: operationId ? { 'Idempotency-Key': operationId } : undefined,
    });
  },

  // Folders & Tags
  listFolders(): Promise<{ folders: FolderWithCount[] }> {
    return requestJson<{ folders: FolderWithCount[] }>('/api/folders');
  },

  createFolder(name: string, parentId: string | null = null): Promise<Folder> {
    return requestJson<Folder>('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name, parentId }),
    });
  },

  updateFolder(id: string, patch: UpdateFolderRequest): Promise<Folder> {
    return requestJson<Folder>(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteFolder(id: string): Promise<{ deletedFolderIds: string[] }> {
    return requestJson<{ deletedFolderIds: string[] }>(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listTags(): Promise<{ tags: TagCount[] }> {
    return requestJson<{ tags: TagCount[] }>('/api/tags');
  },

  // Settings & Index
  getSettingsInfo(): Promise<SettingsInfo> {
    return requestJson<SettingsInfo>('/api/settings/info');
  },

  rebuildIndex(): Promise<{ ok: boolean; papers: number; folders: number }> {
    return requestJson('/api/index/rebuild', { method: 'POST' });
  },

  // ACP Agents
  getAgents(): Promise<AgentsFile> {
    return requestJson<AgentsFile>('/api/agents');
  },

  saveAgents(data: AgentsFile): Promise<AgentsFile> {
    return requestJson<AgentsFile>('/api/agents', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  testAgent(agent: AgentConfig): Promise<AgentTestResult> {
    return requestJson<AgentTestResult>('/api/agents/test', {
      method: 'POST',
      body: JSON.stringify(agent),
    });
  },

  // ACP Chats
  listChats(paperId: string): Promise<{ chats: ChatSummary[] }> {
    return requestJson<{ chats: ChatSummary[] }>(
      `/api/papers/${encodeURIComponent(paperId)}/chats`,
    );
  },

  createChat(paperId: string, agentId?: string): Promise<ChatRecord> {
    return requestJson<ChatRecord>(`/api/papers/${encodeURIComponent(paperId)}/chats`, {
      method: 'POST',
      body: JSON.stringify(agentId ? { agentId } : {}),
    });
  },

  getChat(paperId: string, chatId: string): Promise<ChatRecord> {
    return requestJson<ChatRecord>(
      `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(chatId)}`,
    );
  },

  deleteChat(paperId: string, chatId: string): Promise<void> {
    return requestJson<void>(
      `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(chatId)}`,
      { method: 'DELETE' },
    );
  },

  uploadChatAttachment(paperId: string, chatId: string, file: File): Promise<ChatAttachment> {
    const form = new FormData();
    form.append('file', file, file.name || 'pasted-image.png');
    return requestJson<ChatAttachment>(
      `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(chatId)}/attachments`,
      {
        method: 'POST',
        body: form,
      },
    );
  },

  deleteChatAttachment(paperId: string, chatId: string, attachmentId: string): Promise<void> {
    return requestJson<void>(
      `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'DELETE' },
    );
  },

  chatAttachmentUrl(paperId: string, chatId: string, attachmentId: string): string {
    return `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(attachmentId)}`;
  },

  chatWsUrl(chatId: string, autoConnect = true): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = autoConnect ? '' : '?autoConnect=false';
    return `${proto}//${window.location.host}/api/chats/${encodeURIComponent(chatId)}/ws${qs}`;
  },

  // Google Drive Sync
  getSyncStatus(): Promise<SyncStatus> {
    return requestJson<SyncStatus>('/api/sync/status');
  },

  saveSyncCredentials(clientId: string, clientSecret: string): Promise<SyncStatus> {
    return requestJson<SyncStatus>('/api/sync/config', {
      method: 'PUT',
      body: JSON.stringify({ clientId, clientSecret }),
    });
  },

  startSyncAuth(): Promise<{ authUrl: string }> {
    return requestJson<{ authUrl: string }>('/api/sync/auth/start', { method: 'POST' });
  },

  disconnectSync(): Promise<SyncStatus> {
    return requestJson<SyncStatus>('/api/sync/disconnect', { method: 'POST' });
  },

  runSync(): Promise<SyncReport> {
    return requestJson<SyncReport>('/api/sync/run', { method: 'POST' });
  },
};
