import { z } from 'zod';
import { NoteProposalSchema, type NoteProposal } from './notes.js';
import { isSafeBareFilename } from './filename.js';

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes a date string (YYYY, YYYY-MM, YYYY-MM-DD, or ISO timestamp)
 * into a strict YYYY-MM-DD calendar date.
 */
export function normalizeDateString(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;

  // ISO timestamp e.g. 2017-06-12T17:57:34Z
  const isoPrefix = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  let ymd: string;
  if (isoPrefix) {
    ymd = isoPrefix[1];
  } else if (/^\d{4}-\d{2}$/.test(raw)) {
    ymd = `${raw}-01`;
  } else if (/^\d{4}$/.test(raw)) {
    ymd = `${raw}-01-01`;
  } else {
    return null;
  }

  const [yStr, mStr, dStr] = ymd.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return ymd;
}

/**
 * Trims tags, removes empties, and deduplicates case-insensitively.
 */
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const t of tags) {
    const cleaned = t.trim().replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(cleaned);
    }
  }
  return result;
}

export function normalizeAuthors(authors: string[]): string[] {
  return authors
    .map((a) => a.trim().replace(/\s+/g, ' '))
    .filter((a) => a.length > 0);
}

export const PaperSourceSchema = z.enum(['arxiv', 'local']);
export type PaperSource = z.infer<typeof PaperSourceSchema>;

export const READ_STATUS_VALUES = ['not_reading', 'to_read', 'in_progress', 'read'] as const;
export const ReadStatusSchema = z.enum(READ_STATUS_VALUES);
export type ReadStatus = z.infer<typeof ReadStatusSchema>;

export const PaperMetaSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: z.string().min(1),
  title: z.string().min(1),
  authors: z.array(z.string()),
  publishedDate: z.string().regex(ISO_DATE_RE, 'Expected YYYY-MM-DD date'),
  source: PaperSourceSchema,
  arxivId: z.string().nullable().default(null),
  sourceUrl: z.string().nullable().default(null),
  pdfFilename: z.string().refine(isSafeBareFilename, 'Invalid bare PDF filename'),
  folderIds: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  readStatus: ReadStatusSchema.default('not_reading'),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable().default(null),
  // Only IDs the deleting device actually observed. Never put note text in metadata.
  deletedNoteRevisions: z.array(z.string().ulid()).optional(),
});
export type PaperMeta = z.infer<typeof PaperMetaSchema>;

export const PaperDetailSchema = PaperMetaSchema.extend({
  lastPage: z.number().int().min(1).default(1),
  paperDir: z.string().optional(),
});
export type PaperDetail = z.infer<typeof PaperDetailSchema>;

export const FolderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  parentId: z.string().nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable().default(null),
});
export type Folder = z.infer<typeof FolderSchema>;

export const TaxonomySchema = z.object({
  schemaVersion: z.literal(1).default(1),
  folders: z.array(FolderSchema).default([]),
});
export type Taxonomy = z.infer<typeof TaxonomySchema>;

export const TagCountSchema = z.object({
  tag: z.string(),
  count: z.number().int().nonnegative(),
});
export type TagCount = z.infer<typeof TagCountSchema>;

export const AgentConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const AgentsFileSchema = z.object({
  defaultAgentId: z.string().min(1),
  agents: z.array(AgentConfigSchema),
});
export type AgentsFile = z.infer<typeof AgentsFileSchema>;

export const ToolCallRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string().optional(),
  status: z.string().optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const ChatAttachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.literal('image'),
  mimeType: z.string().min(1),
  filename: z.string().min(1),
  size: z.number().int().nonnegative(),
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

export const ChatMessagePartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('thought'), text: z.string() }),
  z.object({ type: z.literal('tool_call'), toolCall: ToolCallRecordSchema }),
]);
export type ChatMessagePart = z.infer<typeof ChatMessagePartSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  attachments: z.array(ChatAttachmentSchema).optional(),
  thoughts: z.string().optional(),
  toolCalls: z.array(ToolCallRecordSchema).optional(),
  parts: z.array(ChatMessagePartSchema).optional(),
  noteProposals: z.array(NoteProposalSchema).optional(),
  createdAt: z.string().datetime(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const AcpSelectOptionSchema = z.object({
  value: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
});
export type AcpSelectOption = z.infer<typeof AcpSelectOptionSchema>;

export const AcpSelectGroupSchema = z.object({
  group: z.string(),
  name: z.string(),
  options: z.array(AcpSelectOptionSchema),
});
export type AcpSelectGroup = z.infer<typeof AcpSelectGroupSchema>;

export const AcpConfigOptionSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable().optional(),
    category: z.string().nullable().optional(),
    type: z.literal('select'),
    currentValue: z.string(),
    options: z.union([z.array(AcpSelectOptionSchema), z.array(AcpSelectGroupSchema)]),
  }),
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable().optional(),
    category: z.string().nullable().optional(),
    type: z.literal('boolean'),
    currentValue: z.boolean(),
  }),
]);
export type AcpConfigOption = z.infer<typeof AcpConfigOptionSchema>;

export const AcpModeItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
});
export type AcpModeItem = z.infer<typeof AcpModeItemSchema>;

export const AcpModeStateSchema = z.object({
  currentModeId: z.string(),
  availableModes: z.array(AcpModeItemSchema),
});
export type AcpModeState = z.infer<typeof AcpModeStateSchema>;

export const ChatRecordSchema = z.object({
  id: z.string(),
  paperId: z.string(),
  title: z.string(),
  agentId: z.string(),
  acpSessionId: z.string().nullable().default(null),
  configSelections: z.record(z.string(), z.union([z.string(), z.boolean()])).default({}),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  messages: z.array(ChatMessageSchema).default([]),
});
export type ChatRecord = z.infer<typeof ChatRecordSchema>;

export const ChatSummarySchema = ChatRecordSchema.omit({
  messages: true,
  configSelections: true,
}).extend({
  messageCount: z.number().int().nonnegative(),
});
export type ChatSummary = z.infer<typeof ChatSummarySchema>;

export const SyncFailureSchema = z.object({
  scope: z.enum(['taxonomy', 'paper', 'notes', 'manifest']),
  paperId: z.string().optional(),
  title: z.string().optional(),
  message: z.string(),
});
export type SyncFailure = z.infer<typeof SyncFailureSchema>;

export const SyncReportSchema = z.object({
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  uploadedPapers: z.number().int().nonnegative(),
  downloadedPapers: z.number().int().nonnegative(),
  updatedMetadata: z.number().int().nonnegative(),
  deletedPapers: z.number().int().nonnegative(),
  taxonomyMerged: z.boolean(),
  syncedNotePapers: z.number().int().nonnegative().default(0),
  noteConflicts: z.array(z.object({
    paperId: z.string(),
    title: z.string(),
    count: z.number().int().positive(),
    recovered: z.literal(true).optional(),
  })).default([]),
  failures: z.array(SyncFailureSchema),
  localActiveCount: z.number().int().nonnegative(),
  remoteActiveCount: z.number().int().nonnegative(),
  consistent: z.boolean(),
});
export type SyncReport = z.infer<typeof SyncReportSchema>;

export const SyncStatusSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  clientId: z.string().nullable(),
  hasClientSecret: z.boolean(),
  redirectUri: z.string(),
  scope: z.string(),
  accountEmail: z.string().nullable(),
  syncing: z.boolean(),
  lastSyncAt: z.string().datetime().nullable(),
  lastReport: SyncReportSchema.nullable(),
});
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

// Request DTOs
export const ImportArxivRequestSchema = z.object({
  input: z.string().min(1),
  folderIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  readStatus: ReadStatusSchema.optional(),
});
export type ImportArxivRequest = z.infer<typeof ImportArxivRequestSchema>;

export const ImportLocalJsonRequestSchema = z.object({
  sourcePath: z.string().min(1),
  title: z.string().min(1),
  authors: z.array(z.string()).default([]),
  publishedDate: z.string().min(1),
  folderIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  readStatus: ReadStatusSchema.optional(),
});
export type ImportLocalJsonRequest = z.infer<typeof ImportLocalJsonRequestSchema>;

export const UpdatePaperRequestSchema = z.object({
  title: z.string().min(1).optional(),
  authors: z.array(z.string()).optional(),
  publishedDate: z.string().min(1).optional(),
  folderIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  readStatus: ReadStatusSchema.optional(),
});
export type UpdatePaperRequest = z.infer<typeof UpdatePaperRequestSchema>;

export const CreateFolderRequestSchema = z.object({
  name: z.string().min(1),
  parentId: z.string().nullable().optional(),
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequestSchema>;

export const UpdateFolderRequestSchema = z.object({
  name: z.string().min(1).optional(),
  parentId: z.string().nullable().optional(),
});
export type UpdateFolderRequest = z.infer<typeof UpdateFolderRequestSchema>;

// WebSocket Chat Events
export type ChatConnectionState = 'connecting' | 'ready' | 'running' | 'idle' | 'error';

export type WsClientEvent =
  | { type: 'connect' }
  | { type: 'prompt'; text: string; attachmentIds?: string[]; noteRevision?: string; page?: number }
  | { type: 'cancel' }
  | { type: 'permission_response'; requestId: string; optionId?: string; cancelled?: boolean }
  | {
      type: 'set_config_option';
      configId: string;
      value: string | boolean;
      valueType?: 'select' | 'boolean';
    }
  | { type: 'set_mode'; modeId: string };

export type WsServerEvent =
  | {
      type: 'status';
      state: ChatConnectionState;
      agentId: string;
      acpSessionId?: string | null;
      message?: string;
    }
  | {
      type: 'session_config';
      configOptions: AcpConfigOption[];
      modes: AcpModeState | null;
      supportsImages?: boolean;
      supportsNoteTools?: boolean;
    }
  | { type: 'user_message'; message: ChatMessage }
  | { type: 'system_message'; message: ChatMessage }
  | { type: 'assistant_start'; messageId: string; createdAt: string }
  | { type: 'assistant_chunk'; messageId: string; delta: string }
  | { type: 'thought_chunk'; messageId: string; delta: string }
  | { type: 'tool_call'; messageId: string; toolCall: ToolCallRecord }
  | {
      type: 'permission_request';
      requestId: string;
      title: string;
      description?: string;
      options: Array<{ optionId: string; name: string; kind?: string }>;
    }
  | { type: 'note_proposal'; messageId: string; proposal: NoteProposal }
  | { type: 'turn_complete'; messageId: string; stopReason?: string; title?: string }
  | { type: 'error'; message: string };
