import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { ulid } from 'ulid';
import {
  PRINCIPIA_VERSION,
  type AcpConfigOption,
  type AcpModeState,
  type AgentConfig,
  type ChatAttachment,
  type ChatConnectionState,
  type ChatMessage,
  type ChatRecord,
  type ToolCallRecord,
  type WsClientEvent,
  type WsServerEvent,
} from '@principia/shared';
import type { ChatNoteTools, NoteTurn } from './chat-note-tools.js';
import type { FsStore } from '../store/fs-store.js';
import { MAX_CHAT_ATTACHMENTS_PER_MESSAGE, type ChatStore } from './chat-store.js';

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 3000;

export interface AcpTestResult {
  ok: boolean;
  protocolVersion?: number;
  agentName?: string;
  agentVersion?: string;
  loadSession?: boolean;
  error?: string;
}

type EventSink = (event: WsServerEvent) => void;

interface PendingPermission {
  requestId: string;
  event: Extract<WsServerEvent, { type: 'permission_request' }>;
  resolve: (response: acp.RequestPermissionResponse) => void;
}

interface ActiveChatRuntime {
  chatId: string;
  paperId: string;
  paperDir: string;
  agent: AgentConfig;
  proc: ChildProcess | null;
  conn: acp.ClientConnection | null;
  acpSessionId: string | null;
  configOptions: AcpConfigOption[];
  modes: AcpModeState | null;
  supportsImages: boolean | null;
  state: ChatConnectionState;
  initPromise: Promise<void> | null;
  replaying: boolean;
  turnInProgress: boolean;
  activeAssistantMsg: ChatMessage | null;
  noteTurn?: NoteTurn;
  noteTools?: ReturnType<ChatNoteTools['bind']>;
  pendingPermissions: Map<string, PendingPermission>;
  subscribers: Set<EventSink>;
  stderrTail: string[];
  lastActivityAt: number;
  disposed: boolean;
}

function normalizeConfigOptions(
  raw: acp.SessionConfigOption[] | null | undefined,
): AcpConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpConfigOption[] = [];
  for (const item of raw) {
    if (item.type === 'boolean') {
      out.push({
        id: item.id,
        name: item.name,
        description: item.description ?? null,
        category: item.category ?? null,
        type: 'boolean',
        currentValue: Boolean(item.currentValue),
      });
    } else if (item.type === 'select') {
      const options = Array.isArray(item.options)
        ? item.options.map((opt) => {
            if ('group' in opt && Array.isArray(opt.options)) {
              return {
                group: opt.group,
                name: opt.name,
                options: opt.options.map((sub) => ({
                  value: sub.value,
                  name: sub.name,
                  description: sub.description ?? null,
                })),
              };
            }
            const flat = opt as acp.SessionConfigSelectOption;
            return {
              value: flat.value,
              name: flat.name,
              description: flat.description ?? null,
            };
          })
        : [];
      out.push({
        id: item.id,
        name: item.name,
        description: item.description ?? null,
        category: item.category ?? null,
        type: 'select',
        currentValue: String(item.currentValue),
        options: options as AcpConfigOption extends { type: 'select'; options: infer O } ? O : never,
      });
    }
  }
  return out;
}

function normalizeModes(raw: acp.SessionModeState | null | undefined): AcpModeState | null {
  if (!raw || !Array.isArray(raw.availableModes) || raw.availableModes.length === 0) {
    return null;
  }
  return {
    currentModeId: raw.currentModeId,
    availableModes: raw.availableModes.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description ?? null,
    })),
  };
}

function resolveWhich(bin: string): string | undefined {
  try {
    return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || undefined;
  } catch {
    return undefined;
  }
}

function buildSpawnEnv(agent: AgentConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...agent.env };
  const cmdLine = `${agent.command} ${agent.args.join(' ')}`;
  // Ensure official @agentclientprotocol/codex-acp uses host codex binary if CODEX_PATH isn't set
  if (cmdLine.includes('codex-acp') && !env.CODEX_PATH) {
    const codexBin = resolveWhich('codex');
    if (codexBin) {
      env.CODEX_PATH = codexBin;
    }
  }
  return env;
}

function terminateChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // already dead
      }
      resolve();
    }, KILL_GRACE_MS);

    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function extractToolContentOutput(content: acp.ToolCallContent[] | null | undefined): string | undefined {
  if (!content || content.length === 0) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (item.type === 'content' && item.content.type === 'text') {
      parts.push(item.content.text);
    } else if (item.type === 'diff') {
      parts.push(`Diff ${item.path}`);
    } else if (item.type === 'terminal') {
      parts.push(`Terminal ${item.terminalId}`);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

export class AcpManager {
  private readonly runtimes = new Map<string, ActiveChatRuntime>();
  private readonly reaperTimer: NodeJS.Timeout;

  constructor(
    private readonly fsStore: FsStore,
    private readonly chatStore: ChatStore,
    private readonly noteTools: ChatNoteTools,
  ) {
    this.reaperTimer = setInterval(() => {
      void this.reapIdleRuntimes();
    }, 60_000);
    this.reaperTimer.unref();
  }

  private async reapIdleRuntimes(): Promise<void> {
    const now = Date.now();
    for (const [chatId, rt] of this.runtimes.entries()) {
      if (
        !rt.turnInProgress &&
        rt.subscribers.size === 0 &&
        now - rt.lastActivityAt > IDLE_TIMEOUT_MS
      ) {
        await this.disposeRuntime(chatId);
      }
    }
  }

  async shutdownAll(): Promise<void> {
    clearInterval(this.reaperTimer);
    const ids = Array.from(this.runtimes.keys());
    await Promise.all(ids.map((id) => this.disposeRuntime(id)));
  }

  async disposeIdleRuntimes(): Promise<void> {
    const idleIds = Array.from(this.runtimes.entries())
      .filter(([, rt]) => !rt.turnInProgress)
      .map(([id]) => id);
    await Promise.all(idleIds.map((id) => this.disposeRuntime(id)));
  }

  async disposeRuntime(chatId: string): Promise<void> {
    const rt = this.runtimes.get(chatId);
    if (!rt) return;
    this.runtimes.delete(chatId);
    rt.disposed = true;
    rt.noteTools?.revoke();

    for (const pending of rt.pendingPermissions.values()) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    }
    rt.pendingPermissions.clear();

    try {
      rt.conn?.close();
    } catch {
      // ignore
    }
    await terminateChild(rt.proc);
  }

  private broadcast(rt: ActiveChatRuntime, event: WsServerEvent): void {
    for (const sink of rt.subscribers) {
      try {
        sink(event);
      } catch {
        // ignore broken socket
      }
    }
  }

  private broadcastSessionConfig(rt: ActiveChatRuntime): void {
    this.broadcast(rt, {
      type: 'session_config',
      supportsNoteTools: Boolean(rt.noteTools),
      configOptions: rt.configOptions,
      modes: rt.modes,
      ...(rt.supportsImages !== null ? { supportsImages: rt.supportsImages } : {}),
    });
  }

  private setState(rt: ActiveChatRuntime, state: ChatConnectionState, message?: string): void {
    rt.state = state;
    this.broadcast(rt, {
      type: 'status',
      state,
      agentId: rt.agent.id,
      acpSessionId: rt.acpSessionId,
      message,
    });
  }

  async subscribe(
    chatId: string,
    sink: EventSink,
    options?: { autoConnect?: boolean },
  ): Promise<() => void> {
    const chat = await this.chatStore.findChatById(chatId);
    if (!chat) {
      throw new Error(`Chat "${chatId}" not found.`);
    }

    const rt = await this.getOrCreateRuntime(chat);
    rt.subscribers.add(sink);
    rt.lastActivityAt = Date.now();

    // Send immediate current status + session config + any pending permission prompts
    sink({
      type: 'status',
      state: rt.state,
      agentId: rt.agent.id,
      acpSessionId: rt.acpSessionId,
    });
    if (rt.configOptions.length > 0 || rt.modes || rt.supportsImages !== null) {
      sink({
        type: 'session_config',
        supportsNoteTools: Boolean(rt.noteTools),
        configOptions: rt.configOptions,
        modes: rt.modes,
        ...(rt.supportsImages !== null ? { supportsImages: rt.supportsImages } : {}),
      });
    }
    for (const pending of rt.pendingPermissions.values()) {
      sink(pending.event);
    }

    // Only eagerly connect ACP subprocess when requested (e.g. + New Chat)
    if (options?.autoConnect !== false && !rt.conn && !rt.initPromise) {
      void this.ensureConnected(rt).catch((err) => {
        this.broadcast(rt, { type: 'error', message: (err as Error).message });
      });
    }

    return () => {
      rt.subscribers.delete(sink);
      rt.lastActivityAt = Date.now();
    };
  }

  async handleClientEvent(chatId: string, event: WsClientEvent): Promise<void> {
    const chat = await this.chatStore.findChatById(chatId);
    if (!chat) {
      throw new Error(`Chat "${chatId}" not found.`);
    }
    const rt = await this.getOrCreateRuntime(chat);
    rt.lastActivityAt = Date.now();

    if (event.type === 'connect') {
      await this.ensureConnected(rt);
      return;
    }

    if (event.type === 'permission_response') {
      const pending = rt.pendingPermissions.get(event.requestId);
      if (!pending) return;
      rt.pendingPermissions.delete(event.requestId);
      if (event.cancelled || !event.optionId) {
        pending.resolve({ outcome: { outcome: 'cancelled' } });
      } else {
        pending.resolve({
          outcome: { outcome: 'selected', optionId: event.optionId },
        });
      }
      return;
    }

    if (event.type === 'cancel') {
      if (rt.conn && rt.acpSessionId && rt.turnInProgress) {
        await rt.conn.agent
          .notify(acp.methods.agent.session.cancel, { sessionId: rt.acpSessionId })
          .catch(() => {});
      }
      return;
    }

    if (event.type === 'set_config_option') {
      await this.applyConfigOption(rt, event.configId, event.value, event.valueType);
      return;
    }

    if (event.type === 'set_mode') {
      await this.applyMode(rt, event.modeId);
      return;
    }

    if (event.type === 'prompt') {
      const text = event.text;
      const attachmentIds = Array.from(new Set(event.attachmentIds ?? [])).slice(
        0,
        MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
      );
      if (!text.trim() && attachmentIds.length === 0) return;
      if (rt.turnInProgress) {
        this.broadcast(rt, {
          type: 'error',
          message: 'Agent is currently running a turn. Wait or click Stop first.',
        });
        return;
      }
      await this.runPromptTurn(rt, text, attachmentIds, event.noteRevision, event.page);
    }
  }

  private async getOrCreateRuntime(chat: ChatRecord): Promise<ActiveChatRuntime> {
    const existing = this.runtimes.get(chat.id);
    if (existing && !existing.disposed) {
      return existing;
    }

    const agentsFile = await this.fsStore.readAgentsConfig();
    const agent =
      agentsFile.agents.find((a) => a.id === chat.agentId) ??
      agentsFile.agents.find((a) => a.id === agentsFile.defaultAgentId) ??
      agentsFile.agents[0];
    if (!agent) {
      throw new Error('No ACP agent is configured in Settings.');
    }

    const paperDir = this.fsStore.getPaperDir(chat.paperId);
    const rt: ActiveChatRuntime = {
      chatId: chat.id,
      paperId: chat.paperId,
      paperDir,
      agent,
      proc: null,
      conn: null,
      acpSessionId: chat.acpSessionId,
      configOptions: [],
      modes: null,
      supportsImages: null,
      state: 'idle',
      initPromise: null,
      replaying: false,
      turnInProgress: false,
      activeAssistantMsg: null,
      pendingPermissions: new Map(),
      subscribers: new Set(),
      stderrTail: [],
      lastActivityAt: Date.now(),
      disposed: false,
    };

    this.runtimes.set(chat.id, rt);
    return rt;
  }

  private async ensureConnected(rt: ActiveChatRuntime): Promise<void> {
    if (rt.conn && rt.acpSessionId && rt.proc && rt.proc.exitCode === null) {
      return;
    }
    if (rt.initPromise) {
      return rt.initPromise;
    }

    const connectTask = (async () => {
      this.setState(rt, 'connecting');
      rt.stderrTail = [];

      const proc = spawn(rt.agent.command, rt.agent.args, {
        cwd: rt.paperDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildSpawnEnv(rt.agent),
      });
      rt.proc = proc;

      let spawnErr: Error | null = null;
      proc.once('error', (err) => {
        spawnErr = err;
      });

      proc.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) {
            rt.stderrTail.push(line);
            if (rt.stderrTail.length > 30) rt.stderrTail.shift();
          }
        }
      });

      proc.once('exit', (code, signal) => {
        if (rt.disposed) return;
        const wasConnected = Boolean(rt.conn);
        rt.conn = null;
        rt.noteTools?.revoke();
        rt.noteTools = undefined;
        rt.proc = null;
        if (wasConnected) {
          this.setState(
            rt,
            'idle',
            code !== 0 && code !== null
              ? `Agent process exited (code ${code}${signal ? `, signal ${signal}` : ''})`
              : undefined,
          );
        }
      });

      if (!proc.stdin || !proc.stdout) {
        throw new Error(`Failed to open stdio streams for agent "${rt.agent.name}".`);
      }

      const clientApp = acp
        .client({ name: 'Principia' })
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          const kind = params.update.sessionUpdate;
          if (rt.replaying && kind !== 'config_option_update' && kind !== 'current_mode_update') {
            return;
          }
          this.handleSessionUpdate(rt, params.update);
        })
        .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
          return this.handlePermissionRequest(rt, params);
        });

      const stream = acp.ndJsonStream(
        Writable.toWeb(proc.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
      );

      const conn = clientApp.connect(stream);
      rt.conn = conn;

      try {
        if (spawnErr) throw spawnErr;

        const initRes = await conn.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientInfo: { name: 'Principia', version: PRINCIPIA_VERSION },
          clientCapabilities: {},
        });
        rt.supportsImages = Boolean(initRes.agentCapabilities?.promptCapabilities?.image);

        rt.noteTools?.revoke();
        rt.noteTools = initRes.agentCapabilities?.mcpCapabilities?.http
          ? this.noteTools.bind(rt.paperId, () => rt.noteTurn)
          : undefined;
        const mcpServers: acp.McpServer[] = rt.noteTools ? [rt.noteTools.server] : [];
        const chat = await this.chatStore.getChat(rt.paperId, rt.chatId);
        const savedSessionId = chat?.acpSessionId ?? null;
        let activeSessionId: string | null = null;
        let resumedExisting = false;

        if (savedSessionId) {
          // Try session/load or session/resume if agent advertises support
          const canLoad = Boolean(initRes.agentCapabilities?.loadSession);
          const canResume = Boolean(initRes.agentCapabilities?.sessionCapabilities?.resume);

          if (canLoad) {
            try {
              rt.replaying = true;
              const loadRes = await conn.agent.request(acp.methods.agent.session.load, {
                sessionId: savedSessionId,
                cwd: rt.paperDir,
                mcpServers,
              });
              activeSessionId = savedSessionId;
              resumedExisting = true;
              if (loadRes && typeof loadRes === 'object') {
                if ('configOptions' in loadRes && loadRes.configOptions) {
                  rt.configOptions = normalizeConfigOptions(loadRes.configOptions);
                }
                if ('modes' in loadRes && loadRes.modes) {
                  rt.modes = normalizeModes(loadRes.modes);
                }
              }
            } catch {
              activeSessionId = null;
            } finally {
              rt.replaying = false;
            }
          } else if (canResume) {
            try {
              rt.replaying = true;
              const resumeRes = await conn.agent.request(acp.methods.agent.session.resume, {
                sessionId: savedSessionId,
                cwd: rt.paperDir,
                mcpServers,
              });
              activeSessionId = savedSessionId;
              resumedExisting = true;
              if (resumeRes && typeof resumeRes === 'object') {
                if (resumeRes.configOptions) {
                  rt.configOptions = normalizeConfigOptions(resumeRes.configOptions);
                }
                if (resumeRes.modes) {
                  rt.modes = normalizeModes(resumeRes.modes);
                }
              }
            } catch {
              activeSessionId = null;
            } finally {
              rt.replaying = false;
            }
          }
        }

        if (!activeSessionId) {
          const newRes = await conn.agent.request(acp.methods.agent.session.new, {
            cwd: rt.paperDir,
            mcpServers,
          });
          activeSessionId = newRes.sessionId;
          rt.configOptions = normalizeConfigOptions(newRes.configOptions);
          rt.modes = normalizeModes(newRes.modes);

          // Best-effort restore any saved config selections on fallback fresh session
          if (chat?.configSelections && Object.keys(chat.configSelections).length > 0) {
            const entries = Object.entries(chat.configSelections);
            // Apply model first so dependent options (e.g. reasoning_effort) align with the chosen model
            entries.sort(([a], [b]) => (a === 'model' ? -1 : b === 'model' ? 1 : 0));
            for (const [configId, val] of entries) {
              if (configId === '__mode__' && typeof val === 'string') {
                try {
                  await conn.agent.request(acp.methods.agent.session.setMode, {
                    sessionId: activeSessionId,
                    modeId: val,
                  });
                  if (rt.modes) rt.modes = { ...rt.modes, currentModeId: val };
                } catch {
                  // ignore stale saved mode
                }
                continue;
              }
              const opt = rt.configOptions.find((o) => o.id === configId);
              if (!opt) continue;
              try {
                const reqPayload: acp.SetSessionConfigOptionRequest =
                  opt.type === 'boolean' || typeof val === 'boolean'
                    ? {
                        sessionId: activeSessionId,
                        configId,
                        type: 'boolean',
                        value: Boolean(val),
                      }
                    : {
                        sessionId: activeSessionId,
                        configId,
                        value: String(val),
                      };
                const setRes = await conn.agent.request(
                  acp.methods.agent.session.setConfigOption,
                  reqPayload,
                );
                if (setRes?.configOptions) {
                  rt.configOptions = normalizeConfigOptions(setRes.configOptions);
                }
              } catch {
                // ignore stale saved option
              }
            }
          }

          if (chat) {
            const hadHistory = chat.messages.length > 0 && !resumedExisting && savedSessionId !== null;
            chat.acpSessionId = activeSessionId;
            if (hadHistory) {
              const divider: ChatMessage = {
                id: `msg_${ulid()}`,
                role: 'system',
                content: 'Started a fresh ACP session in this paper directory.',
                createdAt: new Date().toISOString(),
              };
              chat.messages.push(divider);
              this.broadcast(rt, { type: 'system_message', message: divider });
            }
            chat.updatedAt = new Date().toISOString();
            await this.chatStore.saveChat(chat);
          }
        }

        rt.acpSessionId = activeSessionId;
        this.broadcastSessionConfig(rt);
        this.setState(rt, 'ready');
      } catch (err) {
        try {
          conn.close();
        } catch {
          // ignore
        }
        await terminateChild(proc);
        rt.conn = null;
        rt.noteTools?.revoke();
        rt.noteTools = undefined;
        rt.proc = null;

        const detail = rt.stderrTail.slice(-5).join('\n');
        const msg = spawnErr
          ? `Failed to start "${rt.agent.command}": ${(spawnErr as Error).message}`
          : `${(err as Error).message}${detail ? `\n${detail}` : ''}`;
        this.setState(rt, 'error', msg);
        throw new Error(msg);
      }
    })();

    rt.initPromise = connectTask;
    try {
      await connectTask;
    } finally {
      rt.initPromise = null;
    }
  }

  private async applyConfigOption(
    rt: ActiveChatRuntime,
    configId: string,
    value: string | boolean,
    valueType?: 'select' | 'boolean',
  ): Promise<void> {
    await this.ensureConnected(rt);
    if (!rt.conn || !rt.acpSessionId) {
      throw new Error('ACP session is not connected.');
    }

    const existingOpt = rt.configOptions.find((o) => o.id === configId);
    const isBool =
      valueType === 'boolean' || existingOpt?.type === 'boolean' || typeof value === 'boolean';

    const reqPayload: acp.SetSessionConfigOptionRequest = isBool
      ? {
          sessionId: rt.acpSessionId,
          configId,
          type: 'boolean',
          value: Boolean(value),
        }
      : {
          sessionId: rt.acpSessionId,
          configId,
          value: String(value),
        };

    const res = await rt.conn.agent.request(
      acp.methods.agent.session.setConfigOption,
      reqPayload,
    );

    if (res?.configOptions) {
      rt.configOptions = normalizeConfigOptions(res.configOptions);
    }

    // Keep rt.modes aligned if the changed option was the mode option
    if (rt.modes && (configId === 'mode' || existingOpt?.category === 'mode') && typeof value === 'string') {
      if (rt.modes.availableModes.some((m) => m.id === value)) {
        rt.modes = { ...rt.modes, currentModeId: value };
      }
    }

    const chat = await this.chatStore.getChat(rt.paperId, rt.chatId);
    if (chat) {
      chat.configSelections = {
        ...(chat.configSelections ?? {}),
        [configId]: isBool ? Boolean(value) : String(value),
      };
      chat.updatedAt = new Date().toISOString();
      await this.chatStore.saveChat(chat);
    }

    this.broadcastSessionConfig(rt);
  }

  private async applyMode(rt: ActiveChatRuntime, modeId: string): Promise<void> {
    await this.ensureConnected(rt);
    if (!rt.conn || !rt.acpSessionId) {
      throw new Error('ACP session is not connected.');
    }

    await rt.conn.agent.request(acp.methods.agent.session.setMode, {
      sessionId: rt.acpSessionId,
      modeId,
    });

    if (rt.modes) {
      rt.modes = { ...rt.modes, currentModeId: modeId };
    }

    const chat = await this.chatStore.getChat(rt.paperId, rt.chatId);
    if (chat) {
      chat.configSelections = {
        ...(chat.configSelections ?? {}),
        __mode__: modeId,
      };
      chat.updatedAt = new Date().toISOString();
      await this.chatStore.saveChat(chat);
    }

    this.broadcastSessionConfig(rt);
  }

  private handleSessionUpdate(rt: ActiveChatRuntime, update: acp.SessionUpdate): void {
    rt.lastActivityAt = Date.now();

    if (update.sessionUpdate === 'config_option_update') {
      rt.configOptions = normalizeConfigOptions(update.configOptions);
      this.broadcastSessionConfig(rt);
      return;
    }

    if (update.sessionUpdate === 'current_mode_update') {
      if (rt.modes) {
        rt.modes = { ...rt.modes, currentModeId: update.currentModeId };
      }
      rt.configOptions = rt.configOptions.map((opt) =>
        opt.type === 'select' && (opt.category === 'mode' || opt.id === 'mode')
          ? { ...opt, currentValue: update.currentModeId }
          : opt,
      );
      this.broadcastSessionConfig(rt);
      return;
    }

    const msg = rt.activeAssistantMsg;
    if (!msg) return;
    if (!msg.parts) msg.parts = [];

    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content.type === 'text' && update.content.text) {
        const delta = update.content.text;
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.type === 'text') {
          last.text += delta;
          msg.content += delta;
        } else {
          msg.parts.push({ type: 'text', text: delta });
          if (msg.content && !msg.content.endsWith('\n')) {
            msg.content += '\n\n';
          }
          msg.content += delta;
        }
        this.broadcast(rt, {
          type: 'assistant_chunk',
          messageId: msg.id,
          delta,
        });
      }
      return;
    }

    if (update.sessionUpdate === 'agent_thought_chunk') {
      if (update.content.type === 'text' && update.content.text) {
        const delta = update.content.text;
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.type === 'thought') {
          last.text += delta;
        } else {
          msg.parts.push({ type: 'thought', text: delta });
        }
        msg.thoughts = (msg.thoughts ?? '') + delta;
        this.broadcast(rt, {
          type: 'thought_chunk',
          messageId: msg.id,
          delta,
        });
      }
      return;
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (!msg.toolCalls) msg.toolCalls = [];
      let tc = msg.toolCalls.find((item) => item.id === update.toolCallId);
      let isNew = false;
      if (!tc) {
        isNew = true;
        tc = {
          id: update.toolCallId,
          title: update.title || update.name || 'Tool Call',
          kind: update.kind ?? undefined,
          status: update.status ?? 'in_progress',
        };
        msg.toolCalls.push(tc);
      }

      if (update.title) tc.title = update.title;
      if (update.kind) tc.kind = update.kind;
      if (update.status) tc.status = update.status;
      if (update.rawInput !== undefined) tc.input = update.rawInput;
      const contentOutput = extractToolContentOutput(update.content);
      if (update.rawOutput !== undefined) {
        tc.output = update.rawOutput;
      } else if (contentOutput !== undefined) {
        tc.output = contentOutput;
      }

      const snapshot: ToolCallRecord = { ...tc };
      if (isNew) {
        msg.parts.push({ type: 'tool_call', toolCall: snapshot });
      } else {
        const existingPart = msg.parts.find(
          (p) => p.type === 'tool_call' && p.toolCall.id === snapshot.id,
        );
        if (existingPart && existingPart.type === 'tool_call') {
          existingPart.toolCall = snapshot;
        } else {
          msg.parts.push({ type: 'tool_call', toolCall: snapshot });
        }
      }

      this.broadcast(rt, {
        type: 'tool_call',
        messageId: msg.id,
        toolCall: snapshot,
      });
    }
  }

  private async handlePermissionRequest(
    rt: ActiveChatRuntime,
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    if (rt.disposed) {
      return { outcome: { outcome: 'cancelled' } };
    }

    const requestId = `perm_${ulid()}`;
    const title = params.toolCall.title || params.toolCall.name || 'Permission Request';
    const description =
      params.toolCall.rawInput !== undefined
        ? typeof params.toolCall.rawInput === 'string'
          ? params.toolCall.rawInput
          : JSON.stringify(params.toolCall.rawInput, null, 2)
        : undefined;

    const event: Extract<WsServerEvent, { type: 'permission_request' }> = {
      type: 'permission_request',
      requestId,
      title,
      description,
      options: params.options.map((o) => ({
        optionId: o.optionId,
        name: o.name,
        kind: o.kind,
      })),
    };

    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      rt.pendingPermissions.set(requestId, { requestId, event, resolve });
      this.broadcast(rt, event);
    });
  }

  private async runPromptTurn(
    rt: ActiveChatRuntime,
    text: string,
    attachmentIds: string[] = [],
    noteRevision?: string,
    page?: number,
  ): Promise<void> {
    try {
      await this.ensureConnected(rt);
    } catch (err) {
      this.broadcast(rt, { type: 'error', message: (err as Error).message });
      return;
    }

    if (!rt.conn || !rt.acpSessionId) {
      this.broadcast(rt, { type: 'error', message: 'ACP session is not connected.' });
      return;
    }

    const loadedAttachments: Array<{ meta: ChatAttachment; data: Buffer }> = [];
    if (attachmentIds.length > 0) {
      if (rt.supportsImages === false) {
        this.broadcast(rt, {
          type: 'error',
          message: `Agent "${rt.agent.name}" does not support image input.`,
        });
        return;
      }
      for (const attId of attachmentIds) {
        const loaded = await this.chatStore.readAttachment(rt.paperId, rt.chatId, attId);
        if (!loaded) {
          this.broadcast(rt, {
            type: 'error',
            message: `Image attachment "${attId}" could not be found. Please re-attach it.`,
          });
          return;
        }
        loadedAttachments.push(loaded);
      }
    }

    const chat = await this.chatStore.getChat(rt.paperId, rt.chatId);
    if (!chat) {
      this.broadcast(rt, { type: 'error', message: 'Chat record not found.' });
      return;
    }

    const now = new Date().toISOString();
    const userMsg: ChatMessage = {
      id: `msg_${ulid()}`,
      role: 'user',
      content: text,
      ...(loadedAttachments.length > 0
        ? { attachments: loadedAttachments.map((a) => a.meta) }
        : {}),
      createdAt: now,
    };

    // Update default title from the first user prompt
    if (chat.title === 'New Chat' || !chat.title.trim()) {
      const compact = text.trim().replace(/\s+/g, ' ');
      if (compact) {
        chat.title = compact.length > 60 ? `${compact.slice(0, 60)}…` : compact;
      } else if (loadedAttachments.length === 1) {
        chat.title = '[Image]';
      } else if (loadedAttachments.length > 1) {
        chat.title = `[${loadedAttachments.length} Images]`;
      }
    }

    chat.messages.push(userMsg);
    chat.updatedAt = now;
    await this.chatStore.saveChat(chat);
    this.broadcast(rt, { type: 'user_message', message: userMsg });

    const assistantMsg: ChatMessage = {
      id: `msg_${ulid()}`,
      role: 'assistant',
      content: '',
      parts: [],
      createdAt: new Date().toISOString(),
    };

    rt.turnInProgress = true;
    rt.activeAssistantMsg = assistantMsg;
    rt.noteTurn = {
      revision: noteRevision,
      page,
      propose: (proposal) => {
        const proposals = (assistantMsg.noteProposals ??= []);
        if (proposals.length >= 8) throw new Error('Too many proposals in a single response.');
        // The host assigns the operation ID once, before streaming and persisting it.
        proposal = { ...proposal, id: ulid() };
        proposals.push(proposal);
        this.broadcast(rt, { type: 'note_proposal', messageId: assistantMsg.id, proposal });
      },
    };
    this.setState(rt, 'running');
    this.broadcast(rt, {
      type: 'assistant_start',
      messageId: assistantMsg.id,
      createdAt: assistantMsg.createdAt,
    });

    let stopReason: string | undefined;
    try {
      const promptBlocks: acp.ContentBlock[] = [];
      if (text.trim()) {
        promptBlocks.push({ type: 'text', text });
      }
      for (const att of loadedAttachments) {
        promptBlocks.push({
          type: 'image',
          mimeType: att.meta.mimeType,
          data: att.data.toString('base64'),
        });
      }

      // Strictly verbatim user prompt + attached images — zero hidden prompt injection
      const res = await rt.conn.agent.request(acp.methods.agent.session.prompt, {
        sessionId: rt.acpSessionId,
        prompt: promptBlocks,
      });
      stopReason = res.stopReason;
    } catch (err) {
      const errMsg = (err as Error).message || 'Prompt failed';
      this.broadcast(rt, { type: 'error', message: errMsg });
      if (!assistantMsg.content) {
        assistantMsg.content = `_Error: ${errMsg}_`;
      }
    } finally {
      rt.turnInProgress = false;
      rt.activeAssistantMsg = null;
      rt.noteTurn = undefined;
      rt.lastActivityAt = Date.now();

      // Persist completed assistant message locally
      const latestChat = (await this.chatStore.getChat(rt.paperId, rt.chatId)) ?? chat;
      latestChat.title = chat.title;
      latestChat.acpSessionId = rt.acpSessionId;
      if (
        assistantMsg.noteProposals?.length ||
        assistantMsg.content ||
        assistantMsg.thoughts ||
        (assistantMsg.toolCalls && assistantMsg.toolCalls.length > 0)
      ) {
        latestChat.messages.push(assistantMsg);
      }
      latestChat.updatedAt = new Date().toISOString();
      await this.chatStore.saveChat(latestChat);

      this.broadcast(rt, {
        type: 'turn_complete',
        messageId: assistantMsg.id,
        stopReason,
        title: latestChat.title,
      });
      this.setState(rt, rt.conn ? 'ready' : 'idle');
    }
  }

  async testAgent(agent: AgentConfig): Promise<AcpTestResult> {
    const proc = spawn(agent.command, agent.args, {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildSpawnEnv(agent),
    });

    const stderrLines: string[] = [];
    let spawnErr: Error | null = null;
    proc.once('error', (err) => {
      spawnErr = err;
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrLines.push(chunk.toString('utf8'));
    });

    if (!proc.stdin || !proc.stdout) {
      await terminateChild(proc);
      return { ok: false, error: 'Failed to open stdio pipes.' };
    }

    const clientApp = acp.client({ name: 'PrincipiaConnectionTest' });
    const stream = acp.ndJsonStream(
      Writable.toWeb(proc.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
    );
    const conn = clientApp.connect(stream);

    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('ACP initialize timed out after 30s')), 30_000),
    );

    try {
      if (spawnErr) throw spawnErr;
      const initRes = await Promise.race([
        conn.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientInfo: { name: 'Principia', version: PRINCIPIA_VERSION },
          clientCapabilities: {},
        }),
        timeout,
      ]);

      return {
        ok: true,
        protocolVersion: initRes.protocolVersion,
        agentName: initRes.agentInfo?.name ?? agent.name,
        agentVersion: initRes.agentInfo?.version ?? undefined,
        loadSession: Boolean(initRes.agentCapabilities?.loadSession),
      };
    } catch (err) {
      const detail = stderrLines.join('').trim().slice(-400);
      return {
        ok: false,
        error: spawnErr
          ? `Cannot execute "${agent.command}": ${(spawnErr as Error).message}`
          : `${(err as Error).message}${detail ? `\n${detail}` : ''}`,
      };
    } finally {
      try {
        conn.close();
      } catch {
        // ignore
      }
      await terminateChild(proc);
    }
  }
}
