import { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Folder,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Send,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AcpConfigOption,
  AcpModeState,
  AcpSelectGroup,
  AcpSelectOption,
  AgentConfig,
  ChatConnectionState,
  ChatMessage,
  ChatMessagePart,
  ChatRecord,
  ChatSummary,
  PaperDetail,
  ToolCallRecord,
  WsClientEvent,
  WsServerEvent,
} from '@principia/shared';
import { api } from '../api/client';

interface AcpChatDrawerProps {
  paper: PaperDetail;
}

type PendingPermission = Extract<WsServerEvent, { type: 'permission_request' }>;

function isSelectGroupArray(
  options: AcpSelectOption[] | AcpSelectGroup[],
): options is AcpSelectGroup[] {
  return options.length > 0 && 'group' in options[0];
}

function flattenSelectOptions(options: AcpSelectOption[] | AcpSelectGroup[]): AcpSelectOption[] {
  if (isSelectGroupArray(options)) {
    return options.flatMap((g) => g.options);
  }
  return options;
}

function isBinaryOnOffSelect(
  opt: Extract<AcpConfigOption, { type: 'select' }>,
): { onValue: string; offValue: string } | null {
  if (isSelectGroupArray(opt.options) || opt.options.length !== 2) return null;
  const vals = opt.options.map((o) => o.value.toLowerCase());
  const onIdx = vals.findIndex((v) => v === 'on' || v === 'true' || v === 'enabled');
  const offIdx = vals.findIndex((v) => v === 'off' || v === 'false' || v === 'disabled');
  if (onIdx !== -1 && offIdx !== -1 && onIdx !== offIdx) {
    return {
      onValue: opt.options[onIdx].value,
      offValue: opt.options[offIdx].value,
    };
  }
  return null;
}

function configOptionSortRank(opt: AcpConfigOption): number {
  const cat = (opt.category ?? '').toLowerCase();
  const id = opt.id.toLowerCase();
  if (cat === 'model' || id === 'model') return 1;
  if (cat === 'thought_level' || id.includes('reason') || id.includes('thought')) return 2;
  if (cat === 'speed' || id.includes('fast')) return 3;
  if (cat === 'mode' || id === 'mode') return 4;
  return 10;
}

function configOptionIcon(opt: AcpConfigOption) {
  const cat = (opt.category ?? '').toLowerCase();
  const id = opt.id.toLowerCase();
  if (cat === 'model' || id === 'model') return <Cpu className="h-3 w-3 shrink-0 text-zinc-400" />;
  if (cat === 'thought_level' || id.includes('reason') || id.includes('thought')) {
    return <Brain className="h-3 w-3 shrink-0 text-zinc-400" />;
  }
  if (cat === 'speed' || id.includes('fast')) return <Zap className="h-3 w-3 shrink-0" />;
  if (cat === 'mode' || id === 'mode') return <Shield className="h-3 w-3 shrink-0 text-zinc-400" />;
  return <SlidersHorizontal className="h-3 w-3 shrink-0 text-zinc-400" />;
}

function normalizeLatexDelimiters(markdown: string): string {
  // Convert LaTeX \(...\) and \[...\] delimiters to $...$ and $$...$$ outside code blocks/spans
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      // Odd indices are code blocks / inline code — leave untouched
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
        .replace(/\\\((.+?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
    })
    .join('');
}

function ToolCallItem({ tool }: { tool: ToolCallRecord }) {
  const [expanded, setExpanded] = useState(false);

  const statusColor =
    tool.status === 'completed'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : tool.status === 'failed'
        ? 'bg-red-50 text-red-700 border-red-200'
        : 'bg-blue-50 text-blue-700 border-blue-200';

  const hasDetail = tool.input !== undefined || tool.output !== undefined;

  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50/80 text-xs">
      <button
        type="button"
        onClick={() => hasDetail && setExpanded((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left"
      >
        {hasDetail ? (
          expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          )
        ) : (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-zinc-700">{tool.title}</span>
        {tool.kind && (
          <span className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
            {tool.kind}
          </span>
        )}
        {tool.status && (
          <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${statusColor}`}>
            {tool.status}
          </span>
        )}
      </button>

      {expanded && hasDetail && (
        <div className="space-y-2 border-t border-stone-200 px-2.5 py-2 font-mono text-[11px] text-zinc-600">
          {tool.input !== undefined && (
            <div>
              <div className="mb-0.5 text-[10px] font-semibold text-zinc-400 uppercase">Input</div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-white p-2 ring-1 ring-stone-200">
                {typeof tool.input === 'string'
                  ? tool.input
                  : JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}
          {tool.output !== undefined && (
            <div>
              <div className="mb-0.5 text-[10px] font-semibold text-zinc-400 uppercase">Output</div>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded bg-white p-2 ring-1 ring-stone-200">
                {typeof tool.output === 'string'
                  ? tool.output
                  : JSON.stringify(tool.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ThoughtBlock({ thoughts }: { thoughts: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50/70 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-zinc-500 hover:text-zinc-700"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        <Brain className="h-3 w-3 shrink-0 text-zinc-400" />
        <span className="font-medium">Thinking</span>
      </button>
      {expanded && (
        <div className="max-h-48 overflow-auto whitespace-pre-wrap border-t border-stone-200 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-zinc-500">
          {thoughts}
        </div>
      )}
    </div>
  );
}

type ActivityItem = Exclude<ChatMessagePart, { type: 'text' }>;
type RenderSegment =
  | { kind: 'text'; text: string }
  | { kind: 'activity'; items: ActivityItem[] };

function getMessageParts(msg: ChatMessage): ChatMessagePart[] {
  if (msg.parts && msg.parts.length > 0) {
    return msg.parts;
  }
  // Backward compatibility for messages saved before chronological parts existed
  const fallback: ChatMessagePart[] = [];
  if (msg.thoughts) {
    fallback.push({ type: 'thought', text: msg.thoughts });
  }
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      fallback.push({ type: 'tool_call', toolCall: tc });
    }
  }
  if (msg.content) {
    fallback.push({ type: 'text', text: msg.content });
  }
  return fallback;
}

function groupMessageSegments(parts: ChatMessagePart[]): RenderSegment[] {
  const segments: RenderSegment[] = [];
  for (const part of parts) {
    if (part.type === 'text') {
      if (!part.text.trim()) continue;
      const last = segments[segments.length - 1];
      if (last && last.kind === 'text') {
        last.text += part.text;
      } else {
        segments.push({ kind: 'text', text: part.text });
      }
    } else {
      if (part.type === 'thought' && !part.text.trim()) continue;
      const last = segments[segments.length - 1];
      if (last && last.kind === 'activity') {
        last.items.push(part);
      } else {
        segments.push({ kind: 'activity', items: [part] });
      }
    }
  }
  return segments;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function TurnProgressIndicator({
  label,
  startedAt,
}: {
  label: string;
  startedAt: string;
}) {
  const [elapsedSec, setElapsedSec] = useState(() =>
    Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)),
  );

  useEffect(() => {
    const startMs = new Date(startedAt).getTime();
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  return (
    <div className="flex items-center gap-2 px-1 py-1 text-xs text-zinc-500">
      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-500" />
      <span>{label}</span>
      <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
        {formatElapsed(elapsedSec)}
      </span>
    </div>
  );
}

function ActivityGroup({
  items,
  isActiveTurn,
}: {
  items: ActivityItem[];
  isActiveTurn: boolean;
}) {
  // Collapsed by default so tool traces never overwhelm the conversation
  const [expanded, setExpanded] = useState(false);

  const tools = items
    .filter((i): i is Extract<ActivityItem, { type: 'tool_call' }> => i.type === 'tool_call')
    .map((i) => i.toolCall);
  const thoughtCount = items.filter((i) => i.type === 'thought').length;

  const runningTool = [...tools]
    .reverse()
    .find((t) => t.status === 'in_progress' || t.status === 'pending');
  const failedCount = tools.filter((t) => t.status === 'failed').length;
  const isBusy = isActiveTurn && Boolean(runningTool);

  const uniqueKinds = Array.from(
    new Set(tools.map((t) => t.kind).filter((k): k is string => Boolean(k))),
  );

  let summaryText: string;
  if (isBusy && runningTool) {
    summaryText = runningTool.title;
  } else if (tools.length > 0 && thoughtCount > 0) {
    summaryText = `Thought · ${tools.length} tool call${tools.length === 1 ? '' : 's'}`;
  } else if (tools.length > 0) {
    summaryText = `${tools.length} tool call${tools.length === 1 ? '' : 's'}`;
  } else {
    summaryText = 'Thinking';
  }

  return (
    <div className="rounded-lg border border-stone-200/90 bg-stone-50/70">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-zinc-600 transition-colors hover:bg-stone-100/80 hover:text-zinc-900"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}
        {isBusy ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-500" />
        ) : tools.length > 0 ? (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        ) : (
          <Brain className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}

        <span className="min-w-0 flex-1 truncate font-medium">{summaryText}</span>

        {isBusy && tools.length > 1 && (
          <span className="shrink-0 font-mono text-[10px] text-zinc-400">
            {tools.length} calls
          </span>
        )}

        {!isBusy && uniqueKinds.length > 0 && (
          <span className="hidden shrink-0 items-center gap-1 sm:inline-flex">
            {uniqueKinds.slice(0, 3).map((kind) => (
              <span
                key={kind}
                className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500"
              >
                {kind}
              </span>
            ))}
          </span>
        )}

        {failedCount > 0 && (
          <span className="shrink-0 rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] text-red-600 ring-1 ring-red-200/70">
            {failedCount} failed
          </span>
        )}
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-stone-200/80 bg-white/70 p-2">
          {items.map((item, idx) =>
            item.type === 'thought' ? (
              <ThoughtBlock key={`thought-${idx}`} thoughts={item.text} />
            ) : (
              <ToolCallItem key={item.toolCall.id} tool={item.toolCall} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function AcpChatDrawer({ paper }: AcpChatDrawerProps) {
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChat, setActiveChat] = useState<ChatRecord | null>(null);
  const [autoConnectActiveChat, setAutoConnectActiveChat] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [connState, setConnState] = useState<ChatConnectionState>('idle');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [configOptions, setConfigOptions] = useState<AcpConfigOption[]>([]);
  const [modes, setModes] = useState<AcpModeState | null>(null);
  const [updatingConfigId, setUpdatingConfigId] = useState<string | null>(null);
  const [pendingPermissions, setPendingPermissions] = useState<PendingPermission[]>([]);
  const [input, setInput] = useState('');
  const [initializing, setInitializing] = useState(true);
  const [creatingChat, setCreatingChat] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const scrollToBottom = useCallback(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, []);

  useEffect(() => {
    if (activeChat) {
      scrollToBottom();
    }
  }, [activeChat, messages, pendingPermissions, scrollToBottom]);

  // Load configured agents + existing chat list without creating or starting any ACP session
  useEffect(() => {
    let cancelled = false;
    setInitializing(true);
    setErrorMsg(null);
    setActiveChat(null);
    setAutoConnectActiveChat(false);
    setMessages([]);
    setConnState('idle');
    setConfigOptions([]);
    setModes(null);

    const bootstrap = async () => {
      try {
        const [agentsFile, chatsRes] = await Promise.all([
          api.getAgents(),
          api.listChats(paper.id),
        ]);
        if (cancelled) return;

        setAgents(agentsFile.agents);
        setChats(chatsRes.chats);
        const defaultId = agentsFile.defaultAgentId || agentsFile.agents[0]?.id || '';
        setSelectedAgentId(defaultId);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg((err as Error).message);
        }
      } finally {
        if (!cancelled) setInitializing(false);
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [paper.id]);

  // Connect WebSocket only when a chat is actively opened
  useEffect(() => {
    if (!activeChat?.id) return;

    setErrorMsg(null);
    setPendingPermissions([]);
    setConfigOptions([]);
    setModes(null);
    setUpdatingConfigId(null);
    setConnState(autoConnectActiveChat ? 'connecting' : 'idle');
    setStatusNote(null);

    const ws = new WebSocket(api.chatWsUrl(activeChat.id, autoConnectActiveChat));
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      let data: WsServerEvent;
      try {
        data = JSON.parse(String(evt.data)) as WsServerEvent;
      } catch {
        return;
      }

      if (data.type === 'status') {
        setConnState(data.state);
        setStatusNote(data.message ?? null);
        return;
      }

      if (data.type === 'session_config') {
        setConfigOptions(data.configOptions);
        setModes(data.modes);
        setUpdatingConfigId(null);
        return;
      }

      if (data.type === 'error') {
        setErrorMsg(data.message);
        setUpdatingConfigId(null);
        return;
      }

      if (data.type === 'user_message' || data.type === 'system_message') {
        setMessages((prev) => {
          if (prev.some((m) => m.id === data.message.id)) return prev;
          return [...prev, data.message];
        });
        return;
      }

      if (data.type === 'assistant_start') {
        setMessages((prev) => {
          if (prev.some((m) => m.id === data.messageId)) return prev;
          return [
            ...prev,
            {
              id: data.messageId,
              role: 'assistant',
              content: '',
              parts: [],
              createdAt: data.createdAt,
            },
          ];
        });
        return;
      }

      if (data.type === 'assistant_chunk') {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== data.messageId) return m;
            const prevParts = m.parts ? [...m.parts] : getMessageParts(m);
            const last = prevParts[prevParts.length - 1];
            let nextContent = m.content;
            if (last && last.type === 'text') {
              prevParts[prevParts.length - 1] = { type: 'text', text: last.text + data.delta };
              nextContent += data.delta;
            } else {
              prevParts.push({ type: 'text', text: data.delta });
              if (nextContent && !nextContent.endsWith('\n')) nextContent += '\n\n';
              nextContent += data.delta;
            }
            return { ...m, content: nextContent, parts: prevParts };
          }),
        );
        return;
      }

      if (data.type === 'thought_chunk') {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== data.messageId) return m;
            const prevParts = m.parts ? [...m.parts] : getMessageParts(m);
            const last = prevParts[prevParts.length - 1];
            if (last && last.type === 'thought') {
              prevParts[prevParts.length - 1] = { type: 'thought', text: last.text + data.delta };
            } else {
              prevParts.push({ type: 'thought', text: data.delta });
            }
            return { ...m, thoughts: (m.thoughts ?? '') + data.delta, parts: prevParts };
          }),
        );
        return;
      }

      if (data.type === 'tool_call') {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== data.messageId) return m;
            const existing = m.toolCalls ?? [];
            const idx = existing.findIndex((t) => t.id === data.toolCall.id);
            const nextTools =
              idx === -1
                ? [...existing, data.toolCall]
                : existing.map((t, i) => (i === idx ? data.toolCall : t));

            const prevParts = m.parts ? [...m.parts] : getMessageParts(m);
            const partIdx = prevParts.findIndex(
              (p) => p.type === 'tool_call' && p.toolCall.id === data.toolCall.id,
            );
            if (partIdx === -1) {
              prevParts.push({ type: 'tool_call', toolCall: data.toolCall });
            } else {
              prevParts[partIdx] = { type: 'tool_call', toolCall: data.toolCall };
            }

            return { ...m, toolCalls: nextTools, parts: prevParts };
          }),
        );
        return;
      }

      if (data.type === 'permission_request') {
        setPendingPermissions((prev) => {
          if (prev.some((p) => p.requestId === data.requestId)) return prev;
          return [...prev, data];
        });
        return;
      }

      if (data.type === 'turn_complete') {
        if (data.title) {
          const nextTitle = data.title;
          setActiveChat((prev) =>
            prev && prev.id === activeChat.id ? { ...prev, title: nextTitle } : prev,
          );
          setChats((prev) =>
            prev.map((c) =>
              c.id === activeChat.id
                ? {
                    ...c,
                    title: nextTitle,
                    updatedAt: new Date().toISOString(),
                    messageCount: c.messageCount + 2,
                  }
                : c,
            ),
          );
        }
      }
    };

    ws.onerror = () => {
      setErrorMsg('WebSocket connection error.');
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
    };

    return () => {
      ws.close();
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
    };
  }, [activeChat?.id, autoConnectActiveChat]);

  const sendWs = (payload: WsClientEvent) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg('Chat connection is not open yet.');
      return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
  };

  const refreshChatList = async () => {
    const listRes = await api.listChats(paper.id);
    setChats(listRes.chats);
  };

  const handleNewChat = async (agentIdOverride?: string) => {
    if (creatingChat) return;
    const targetAgent = agentIdOverride ?? selectedAgentId;
    setErrorMsg(null);
    setCreatingChat(true);
    try {
      const created = await api.createChat(paper.id, targetAgent || undefined);
      setAutoConnectActiveChat(true);
      setActiveChat(created);
      setSelectedAgentId(created.agentId);
      setMessages([]);
      await refreshChatList();
      setTimeout(() => textareaRef.current?.focus(), 30);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCreatingChat(false);
    }
  };

  const handleOpenExistingChat = async (chatId: string) => {
    setErrorMsg(null);
    try {
      const record = await api.getChat(paper.id, chatId);
      setAutoConnectActiveChat(false);
      setActiveChat(record);
      setSelectedAgentId(record.agentId);
      setMessages(record.messages);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleBackToList = () => {
    setActiveChat(null);
    setAutoConnectActiveChat(false);
    setMessages([]);
    setConnState('idle');
    setConfigOptions([]);
    setModes(null);
    setPendingPermissions([]);
    setErrorMsg(null);
    void refreshChatList().catch(() => {});
  };

  const handleDeleteChat = async (chatId: string) => {
    const ok = window.confirm('Delete this chat history?');
    if (!ok) return;
    await api.deleteChat(paper.id, chatId);
    if (activeChat?.id === chatId) {
      setActiveChat(null);
      setAutoConnectActiveChat(false);
      setMessages([]);
      setConnState('idle');
      setConfigOptions([]);
      setModes(null);
      setPendingPermissions([]);
    }
    await refreshChatList();
  };

  const handleStartIdleSession = () => {
    setErrorMsg(null);
    setConnState('connecting');
    sendWs({ type: 'connect' });
  };

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed || connState === 'running') return;
    setErrorMsg(null);
    if (sendWs({ type: 'prompt', text: trimmed })) {
      setInput('');
    }
  };

  const handleCancel = () => {
    sendWs({ type: 'cancel' });
  };

  const handlePermissionDecision = (
    requestId: string,
    optionId?: string,
    cancelled?: boolean,
  ) => {
    setPendingPermissions((prev) => prev.filter((p) => p.requestId !== requestId));
    sendWs({
      type: 'permission_response',
      requestId,
      optionId,
      cancelled,
    });
  };

  const handleSetConfigOption = (
    configId: string,
    value: string | boolean,
    valueType: 'select' | 'boolean',
  ) => {
    if (isRunning) return;
    setErrorMsg(null);
    setUpdatingConfigId(configId);
    sendWs({ type: 'set_config_option', configId, value, valueType });
  };

  const handleSetMode = (modeId: string) => {
    if (isRunning) return;
    setErrorMsg(null);
    setUpdatingConfigId('__mode__');
    sendWs({ type: 'set_mode', modeId });
  };

  const sortedConfigOptions = [...configOptions].sort(
    (a, b) => configOptionSortRank(a) - configOptionSortRank(b),
  );
  const hasModeConfigOption = sortedConfigOptions.some(
    (o) => o.id.toLowerCase() === 'mode' || (o.category ?? '').toLowerCase() === 'mode',
  );
  const showFallbackModeSelector =
    !hasModeConfigOption && modes !== null && modes.availableModes.length > 0;

  const activeAgent = agents.find((a) => a.id === (activeChat?.agentId ?? selectedAgentId));
  const agentNameById = (agentId: string) =>
    agents.find((a) => a.id === agentId)?.name ?? agentId;
  const isRunning = connState === 'running';

  const statusDotColor =
    connState === 'ready'
      ? 'bg-emerald-500'
      : connState === 'running' || connState === 'connecting'
        ? 'bg-blue-500 animate-pulse'
        : connState === 'error'
          ? 'bg-red-500'
          : 'bg-zinc-300';

  // View 1: Idle Chat List (no session started, no empty chat created on drawer open)
  if (!activeChat) {
    return (
      <div className="flex h-full flex-col bg-white">
        {/* List Header */}
        <div className="flex items-center justify-between gap-2 border-b border-stone-200 bg-stone-50/70 px-3 py-2">
          <select
            value={selectedAgentId}
            onChange={(e) => setSelectedAgentId(e.target.value)}
            aria-label="Agent for new chat"
            className="min-w-0 max-w-[165px] rounded-md border border-stone-200 bg-white px-2 py-1 text-xs font-medium text-zinc-700 outline-none focus:border-blue-500"
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={creatingChat || initializing}
            onClick={() => void handleNewChat()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {creatingChat ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            New Chat
          </button>
        </div>

        {/* List Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {initializing ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading conversations...
            </div>
          ) : chats.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center">
              <div className="mb-3 rounded-full bg-stone-100 p-3 text-zinc-400">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-zinc-800">No conversations yet</p>
              <p className="mt-1 max-w-xs text-xs text-zinc-400">
                Start a new ACP session directly inside this paper&apos;s directory when you&apos;re ready.
              </p>
              <div className="mt-3 inline-flex max-w-full items-center gap-1.5 rounded-md bg-stone-100 px-2.5 py-1 font-mono text-[11px] text-zinc-500">
                <Folder className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  papers/{paper.id}/ ({paper.pdfFilename})
                </span>
              </div>
              <button
                type="button"
                disabled={creatingChat}
                onClick={() => void handleNewChat()}
                className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                New Chat with {agentNameById(selectedAgentId)}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
                  Previous Conversations ({chats.length})
                </span>
                <span className="text-[11px] text-zinc-400">Not running</span>
              </div>

              {chats.map((chat) => (
                <div
                  key={chat.id}
                  className="group flex items-start gap-2 rounded-lg border border-stone-200 bg-white p-3 transition-colors hover:border-stone-300 hover:bg-stone-50/80"
                >
                  <button
                    type="button"
                    onClick={() => void handleOpenExistingChat(chat.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-xs font-medium text-zinc-900 group-hover:text-blue-600">
                      {chat.title}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                      <span className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 font-medium text-zinc-600">
                        <Bot className="h-2.5 w-2.5" />
                        {agentNameById(chat.agentId)}
                      </span>
                      <span>
                        {chat.messageCount} {chat.messageCount === 1 ? 'message' : 'messages'}
                      </span>
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="h-2.5 w-2.5" />
                        {new Date(chat.updatedAt).toLocaleString()}
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    title="Delete chat"
                    onClick={() => void handleDeleteChat(chat.id)}
                    className="rounded p-1 text-zinc-400 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {errorMsg && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-pre-wrap">{errorMsg}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // View 2: Opened Conversation
  return (
    <div className="flex h-full flex-col bg-white">
      {/* Active Chat Header */}
      <div className="flex items-center gap-1.5 border-b border-stone-200 bg-stone-50/70 px-3 py-2">
        <button
          type="button"
          onClick={handleBackToList}
          title="Back to chat list"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-zinc-600 hover:bg-stone-200/70 hover:text-zinc-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Chats
        </button>

        <span className="h-4 w-px shrink-0 bg-stone-200" />

        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${statusDotColor}`}
            title={`Status: ${connState}${statusNote ? ` — ${statusNote}` : ''}`}
          />
          <span className="shrink-0 rounded bg-stone-200/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700">
            {activeAgent?.name ?? activeChat.agentId}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-xs text-zinc-500"
            title={activeChat.title}
          >
            {activeChat.title}
          </span>
        </div>

        <button
          type="button"
          disabled={creatingChat}
          onClick={() => void handleNewChat()}
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          New
        </button>

        <button
          type="button"
          onClick={() => void handleDeleteChat(activeChat.id)}
          title="Delete current chat"
          className="rounded-md p-1 text-zinc-400 hover:bg-stone-200/80 hover:text-red-600"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Messages Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <div className="mb-3 rounded-full bg-stone-100 p-2.5 text-zinc-500">
              <Bot className="h-5 w-5" />
            </div>
            <p className="text-xs font-medium text-zinc-700">
              {activeAgent?.name ?? 'ACP Agent'}
            </p>
            <div className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md bg-stone-100 px-2.5 py-1 font-mono text-[11px] text-zinc-500">
              <Folder className="h-3 w-3 shrink-0" />
              <span className="truncate">
                papers/{paper.id}/ ({paper.pdfFilename})
              </span>
            </div>
            {connState === 'connecting' && (
              <p className="mt-3 flex items-center gap-1.5 text-[11px] text-blue-600">
                <Loader2 className="h-3 w-3 animate-spin" />
                Starting local ACP process...
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => {
              if (msg.role === 'system') {
                return (
                  <div
                    key={msg.id}
                    className="flex items-center gap-2 py-1 text-[11px] text-zinc-400"
                  >
                    <span className="h-px flex-1 bg-stone-200" />
                    <span>{msg.content}</span>
                    <span className="h-px flex-1 bg-stone-200" />
                  </div>
                );
              }

              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-zinc-900 px-3.5 py-2 text-sm text-white">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              const segments = groupMessageSegments(getMessageParts(msg));
              const isLatestActive = isRunning && messages[messages.length - 1]?.id === msg.id;
              const lastSegment = segments[segments.length - 1];
              const hasActiveTool = Boolean(
                msg.toolCalls?.some((t) => t.status === 'in_progress' || t.status === 'pending'),
              );
              const progressLabel = hasActiveTool
                ? 'Running tool...'
                : lastSegment?.kind === 'text'
                  ? 'Generating response...'
                  : 'Thinking / waiting for model...';

              return (
                <div key={msg.id} className="space-y-2">
                  {segments.map((seg, segIdx) => {
                    if (seg.kind === 'activity') {
                      const isTailActive = isLatestActive && segIdx === segments.length - 1;
                      return (
                        <ActivityGroup
                          key={`${msg.id}-act-${segIdx}`}
                          items={seg.items}
                          isActiveTurn={isTailActive}
                        />
                      );
                    }

                    const isFinalText = segIdx === segments.length - 1 && !isLatestActive;
                    const hasMoreAfter = segIdx < segments.length - 1;

                    return (
                      <div
                        key={`${msg.id}-txt-${segIdx}`}
                        className={
                          hasMoreAfter
                            ? 'principia-prose px-1 py-0.5 text-zinc-600'
                            : isFinalText || !hasMoreAfter
                              ? 'principia-prose rounded-xl bg-stone-50/70 px-3.5 py-2.5 ring-1 ring-stone-200/70'
                              : 'principia-prose px-1 py-0.5'
                        }
                      >
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm, remarkMath]}
                          rehypePlugins={[rehypeKatex]}
                        >
                          {normalizeLatexDelimiters(seg.text)}
                        </ReactMarkdown>
                      </div>
                    );
                  })}

                  {isLatestActive && pendingPermissions.length === 0 && (
                    <TurnProgressIndicator label={progressLabel} startedAt={msg.createdAt} />
                  )}
                </div>
              );
            })}

            {/* Inline ACP Permission Request Cards */}
            {pendingPermissions.map((perm) => (
              <div
                key={perm.requestId}
                className="rounded-xl border border-amber-300 bg-amber-50/90 p-3 text-xs shadow-xs"
              >
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>Permission Required: {perm.title}</span>
                </div>
                {perm.description && (
                  <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded bg-white/90 p-2 font-mono text-[11px] text-zinc-700 ring-1 ring-amber-200">
                    {perm.description}
                  </pre>
                )}
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {perm.options.map((opt) => {
                    const isReject = opt.kind?.startsWith('reject');
                    return (
                      <button
                        key={opt.optionId}
                        type="button"
                        onClick={() => handlePermissionDecision(perm.requestId, opt.optionId)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          isReject
                            ? 'border border-stone-300 bg-white text-zinc-700 hover:bg-stone-100'
                            : 'bg-zinc-900 text-white hover:bg-zinc-800'
                        }`}
                      >
                        {opt.name}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => handlePermissionDecision(perm.requestId, undefined, true)}
                    className="rounded-md px-2.5 py-1 text-xs text-zinc-500 hover:bg-amber-100"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {errorMsg && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="whitespace-pre-wrap">{errorMsg}</span>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Input Footer + Native Harness Session Controls */}
      <div className="border-t border-stone-200 bg-white p-3">
        <div className="rounded-xl border border-stone-300 bg-stone-50/50 p-2 focus-within:border-blue-500 focus-within:bg-white">
          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              rows={2}
              placeholder="Message agent in this paper's directory... (Enter to send, Shift+Enter for newline)"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              className="max-h-36 flex-1 resize-none bg-transparent text-sm text-zinc-900 outline-none placeholder:text-zinc-400"
            />
            {isRunning ? (
              <button
                type="button"
                onClick={handleCancel}
                title="Stop generation"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-600 text-white hover:bg-red-700"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSend}
                disabled={!input.trim() || initializing}
                title="Send message"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-35"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {connState === 'idle' &&
            sortedConfigOptions.length === 0 &&
            !showFallbackModeSelector && (
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-stone-200/70 pt-2 text-[11px] text-zinc-400">
                <span>Session not started — send a message to resume, or start now for model controls.</span>
                <button
                  type="button"
                  onClick={handleStartIdleSession}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-stone-100"
                >
                  <Play className="h-2.5 w-2.5 fill-current" />
                  Start
                </button>
              </div>
            )}

          {(sortedConfigOptions.length > 0 || showFallbackModeSelector) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-stone-200/70 pt-2">
              {sortedConfigOptions.map((opt) => {
                const busy = updatingConfigId === opt.id;
                const disabled = isRunning || connState === 'connecting' || busy;

                if (opt.type === 'boolean') {
                  const active = opt.currentValue;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleSetConfigOption(opt.id, !active, 'boolean')}
                      title={opt.description ? `${opt.name}: ${opt.description}` : opt.name}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        active
                          ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                          : 'border-stone-200 bg-white text-zinc-500 hover:bg-stone-100 hover:text-zinc-800'
                      }`}
                    >
                      {configOptionIcon(opt)}
                      <span>{opt.name}</span>
                      <span className="font-mono text-[10px] opacity-80">
                        {active ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  );
                }

                const binary = isBinaryOnOffSelect(opt);
                if (binary) {
                  const active = opt.currentValue === binary.onValue;
                  const shortLabel = opt.name.replace(/\s*mode$/i, '');
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        handleSetConfigOption(
                          opt.id,
                          active ? binary.offValue : binary.onValue,
                          'select',
                        )
                      }
                      title={opt.description ? `${opt.name}: ${opt.description}` : opt.name}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        active
                          ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                          : 'border-stone-200 bg-white text-zinc-500 hover:bg-stone-100 hover:text-zinc-800'
                      }`}
                    >
                      {configOptionIcon(opt)}
                      <span>{shortLabel}</span>
                    </button>
                  );
                }

                const flatOptions = flattenSelectOptions(opt.options);
                const selectedItem = flatOptions.find((o) => o.value === opt.currentValue);
                const tooltip = [
                  opt.name,
                  opt.description,
                  selectedItem?.description ? `Current: ${selectedItem.description}` : null,
                ]
                  .filter(Boolean)
                  .join(' — ');

                return (
                  <label
                    key={opt.id}
                    title={tooltip}
                    className={`inline-flex max-w-[175px] items-center gap-1 rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[11px] text-zinc-700 transition-colors hover:border-stone-300 ${
                      disabled ? 'opacity-50' : ''
                    }`}
                  >
                    {configOptionIcon(opt)}
                    <select
                      aria-label={opt.name}
                      value={opt.currentValue}
                      disabled={disabled}
                      onChange={(e) => handleSetConfigOption(opt.id, e.target.value, 'select')}
                      className="min-w-0 max-w-[140px] cursor-pointer truncate bg-transparent text-[11px] font-medium text-zinc-700 outline-none disabled:cursor-not-allowed"
                    >
                      {isSelectGroupArray(opt.options)
                        ? opt.options.map((grp) => (
                            <optgroup key={grp.group} label={grp.name}>
                              {grp.options.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.name}
                                </option>
                              ))}
                            </optgroup>
                          ))
                        : opt.options.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.name}
                            </option>
                          ))}
                    </select>
                  </label>
                );
              })}

              {showFallbackModeSelector && modes && (
                <label
                  title="Session Mode"
                  className={`inline-flex max-w-[160px] items-center gap-1 rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[11px] text-zinc-700 hover:border-stone-300 ${
                    isRunning || updatingConfigId === '__mode__' ? 'opacity-50' : ''
                  }`}
                >
                  <Shield className="h-3 w-3 shrink-0 text-zinc-400" />
                  <select
                    aria-label="Session Mode"
                    value={modes.currentModeId}
                    disabled={isRunning || updatingConfigId === '__mode__'}
                    onChange={(e) => handleSetMode(e.target.value)}
                    className="min-w-0 max-w-[130px] cursor-pointer truncate bg-transparent text-[11px] font-medium text-zinc-700 outline-none"
                  >
                    {modes.availableModes.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {updatingConfigId && (
                <Loader2 className="h-3 w-3 animate-spin text-blue-500" />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
