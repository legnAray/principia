import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Database,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react';
import type { AgentConfig, AgentsFile, SyncReport, SyncStatus } from '@principia/shared';
import { api, type AgentTestResult, type SettingsInfo } from '../api/client';

function formatEnvMap(env: Record<string, string> | undefined): string {
  if (!env) return '';
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnvDraft(raw: string): { env: Record<string, string>; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { env: {} };

  // Support pasting a JSON object directly (e.g. { "HTTP_PROXY": "..." } or { "env": { ... } })
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const source =
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        parsed.env &&
        typeof parsed.env === 'object' &&
        !Array.isArray(parsed.env) &&
        Object.keys(parsed).length === 1
          ? (parsed.env as Record<string, unknown>)
          : parsed;
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return { env: {}, error: 'JSON env must be a key-value object.' };
      }
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(source)) {
        const key = k.trim();
        if (!key) continue;
        env[key] = String(v ?? '');
      }
      return { env };
    } catch {
      return { env: {}, error: 'Invalid JSON in environment variables.' };
    }
  }

  const env: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      return {
        env: {},
        error: `Line ${i + 1}: expected KEY=VALUE format (got "${line}").`,
      };
    }
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      env[key] = val;
    }
  }
  return { env };
}

export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildMessage, setRebuildMessage] = useState<string | null>(null);

  // ACP Agents state
  const [agentsFile, setAgentsFile] = useState<AgentsFile | null>(null);
  const [envDrafts, setEnvDrafts] = useState<string[]>([]);
  const [envExpanded, setEnvExpanded] = useState<Record<number, boolean>>({});
  const [envErrors, setEnvErrors] = useState<Record<number, string>>({});
  const [savingAgents, setSavingAgents] = useState(false);
  const [agentsMessage, setAgentsMessage] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, AgentTestResult>>({});

  // Google Drive Sync state
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [savingSync, setSavingSync] = useState(false);
  const [runningSync, setRunningSync] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [latestReport, setLatestReport] = useState<SyncReport | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [settingsData, agentsData, syncData] = await Promise.all([
        api.getSettingsInfo(),
        api.getAgents(),
        api.getSyncStatus(),
      ]);
      setInfo(settingsData);
      setAgentsFile(agentsData);
      setEnvDrafts(agentsData.agents.map((a) => formatEnvMap(a.env)));
      setEnvExpanded((prev) => {
        const next: Record<number, boolean> = { ...prev };
        agentsData.agents.forEach((a, idx) => {
          if (Object.keys(a.env ?? {}).length > 0 && next[idx] === undefined) {
            next[idx] = true;
          }
        });
        return next;
      });
      setEnvErrors({});
      setSyncStatus(syncData);
      if (syncData.clientId) setClientId(syncData.clientId);
      if (syncData.lastReport) setLatestReport(syncData.lastReport);
    } catch (err) {
      console.error('[SettingsPage] Failed loading settings:', err);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Display OAuth callback feedback
  useEffect(() => {
    const syncParam = searchParams.get('sync');
    if (syncParam === 'connected') {
      setSyncMsg({ text: 'Google Drive connected successfully (drive.file scope).' });
      setSearchParams({}, { replace: true });
      void loadAll();
    } else if (syncParam === 'error') {
      const reason = searchParams.get('reason') || 'OAuth authorization failed';
      setSyncMsg({ text: `Google Drive connection failed: ${reason}`, isError: true });
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, loadAll]);

  const handleCopyToken = async () => {
    if (!info?.apiToken) return;
    await navigator.clipboard.writeText(info.apiToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRebuildIndex = async () => {
    setRebuilding(true);
    setRebuildMessage(null);
    try {
      const res = await api.rebuildIndex();
      setRebuildMessage(`Rebuilt index: ${res.papers} active papers, ${res.folders} folders.`);
      await loadAll();
    } catch (err) {
      setRebuildMessage(`Failed: ${(err as Error).message}`);
    } finally {
      setRebuilding(false);
    }
  };

  const updateAgent = (index: number, patch: Partial<AgentConfig>) => {
    setAgentsFile((prev) => {
      if (!prev) return prev;
      const next = prev.agents.map((a, i) => (i === index ? { ...a, ...patch } : a));
      return { ...prev, agents: next };
    });
  };

  const handleAddAgent = () => {
    setAgentsFile((prev) => {
      if (!prev) return prev;
      const id = `agent-${prev.agents.length + 1}`;
      return {
        ...prev,
        agents: [
          ...prev.agents,
          { id, name: 'Custom ACP Agent', command: '', args: [], env: {} },
        ],
      };
    });
    setEnvDrafts((prev) => [...prev, '']);
  };

  const handleRemoveAgent = (index: number) => {
    setAgentsFile((prev) => {
      if (!prev || prev.agents.length <= 1) return prev;
      const next = prev.agents.filter((_, i) => i !== index);
      const defaultAgentId = next.some((a) => a.id === prev.defaultAgentId)
        ? prev.defaultAgentId
        : next[0].id;
      return { defaultAgentId, agents: next };
    });
    setEnvDrafts((prev) => prev.filter((_, i) => i !== index));
    setEnvErrors({});
  };

  const handleEnvChange = (index: number, raw: string) => {
    setEnvDrafts((prev) => prev.map((item, i) => (i === index ? raw : item)));
    const { env, error } = parseEnvDraft(raw);
    if (error) {
      setEnvErrors((prev) => ({ ...prev, [index]: error }));
    } else {
      setEnvErrors((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
      updateAgent(index, { env });
    }
  };

  const handleEnvBlur = (index: number) => {
    const raw = envDrafts[index] ?? '';
    const { env, error } = parseEnvDraft(raw);
    if (!error) {
      setEnvDrafts((prev) => prev.map((item, i) => (i === index ? formatEnvMap(env) : item)));
      updateAgent(index, { env });
    }
  };

  const handleSaveAgents = async () => {
    if (!agentsFile) return;
    // Parse all env drafts cleanly before saving
    const nextAgents: AgentConfig[] = [];
    const nextErrors: Record<number, string> = {};
    for (let i = 0; i < agentsFile.agents.length; i++) {
      const parsed = parseEnvDraft(envDrafts[i] ?? formatEnvMap(agentsFile.agents[i].env));
      if (parsed.error) {
        nextErrors[i] = parsed.error;
      } else {
        nextAgents.push({ ...agentsFile.agents[i], env: parsed.env });
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setEnvErrors(nextErrors);
      setAgentsMessage('Fix environment variable syntax errors before saving.');
      return;
    }

    setSavingAgents(true);
    setAgentsMessage(null);
    try {
      const saved = await api.saveAgents({ ...agentsFile, agents: nextAgents });
      setAgentsFile(saved);
      setEnvDrafts(saved.agents.map((a) => formatEnvMap(a.env)));
      setEnvErrors({});
      setAgentsMessage('Saved ACP agent configuration.');
    } catch (err) {
      setAgentsMessage(`Error: ${(err as Error).message}`);
    } finally {
      setSavingAgents(false);
    }
  };

  const handleTestAgent = async (agent: AgentConfig, idx: number) => {
    const parsed = parseEnvDraft(envDrafts[idx] ?? formatEnvMap(agent.env));
    if (parsed.error) {
      setEnvErrors((prev) => ({ ...prev, [idx]: parsed.error! }));
      return;
    }
    setTestingId(agent.id);
    try {
      const res = await api.testAgent({ ...agent, env: parsed.env });
      setTestResults((prev) => ({ ...prev, [agent.id]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [agent.id]: { ok: false, error: (err as Error).message },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleSaveSyncCreds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSync(true);
    setSyncMsg(null);
    try {
      const updated = await api.saveSyncCredentials(clientId, clientSecret);
      setSyncStatus(updated);
      setClientSecret('');
      setSyncMsg({ text: 'Saved Google OAuth credentials (stored locally with chmod 0600).' });
    } catch (err) {
      setSyncMsg({ text: (err as Error).message, isError: true });
    } finally {
      setSavingSync(false);
    }
  };

  const handleConnectDrive = async () => {
    setSyncMsg(null);
    try {
      const { authUrl } = await api.startSyncAuth();
      window.location.href = authUrl;
    } catch (err) {
      setSyncMsg({ text: (err as Error).message, isError: true });
    }
  };

  const handleDisconnectDrive = async () => {
    const ok = window.confirm('Disconnect Google Drive? Your local and cloud files will not be deleted.');
    if (!ok) return;
    const updated = await api.disconnectSync();
    setSyncStatus(updated);
    setSyncMsg({ text: 'Disconnected Google Drive.' });
  };

  const handleRunSyncNow = async () => {
    setRunningSync(true);
    setSyncMsg(null);
    try {
      const report = await api.runSync();
      setLatestReport(report);
      setSyncMsg({
        text: report.consistent
          ? `Sync complete — ${report.localActiveCount} papers consistent.`
          : report.failures.length
            ? `Sync completed with ${report.failures.length} failure(s).`
            : report.noteConflicts.some((item) => item.recovered)
              ? 'Sync finished. Review the recovered notes below.'
              : 'Local and cloud paper counts differ. Sync again.',
        isError: !report.consistent,
      });
      await loadAll();
    } catch (err) {
      setSyncMsg({ text: (err as Error).message, isError: true });
    } finally {
      setRunningSync(false);
    }
  };

  return (
    <div className="min-h-screen bg-stone-50 pb-16">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-3 px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-stone-100 hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Library
          </Link>
          <span className="h-4 w-px bg-stone-200" />
          <h1 className="text-sm font-semibold text-zinc-900">Settings</h1>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-6 py-8">
        {/* Library Info */}
        <section className="rounded-xl border border-stone-200 bg-white p-6">
          <div className="mb-4 flex items-center gap-2">
            <Database className="h-4 w-4 text-zinc-500" />
            <h2 className="text-sm font-semibold text-zinc-900">Library Storage & Local API</h2>
          </div>

          {info ? (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg bg-stone-50 p-3">
                  <div className="text-zinc-400">Data Directory</div>
                  <div className="mt-1 break-all font-mono text-zinc-800">{info.dataDir}</div>
                </div>
                <div className="rounded-lg bg-stone-50 p-3">
                  <div className="text-zinc-400">Active Papers</div>
                  <div className="mt-1 font-mono text-zinc-800">
                    {info.paperCount} total ({info.unfiledCount} unfiled)
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-1 text-zinc-600">
                  Extension Local API Token (<code className="font-mono">X-Principia-Token</code>)
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={info.apiToken}
                    className="flex-1 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 font-mono text-xs text-zinc-700"
                  />
                  <button
                    type="button"
                    onClick={handleCopyToken}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleRebuildIndex}
                  disabled={rebuilding}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${rebuilding ? 'animate-spin' : ''}`} />
                  {rebuilding ? 'Rebuilding...' : 'Rebuild Search Index'}
                </button>
                {rebuildMessage && <span className="text-zinc-500">{rebuildMessage}</span>}
              </div>
            </div>
          ) : (
            <div className="text-xs text-zinc-400">Loading...</div>
          )}
        </section>

        {/* ACP Agents */}
        <section className="rounded-xl border border-stone-200 bg-white p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-zinc-500" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900">Local ACP Agents</h2>
                <p className="text-xs text-zinc-400">
                  Communicates strictly via standard Agent Client Protocol (stdio JSON-RPC) with your unmodified local runtimes.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleAddAgent}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Agent
            </button>
          </div>

          {agentsFile ? (
            <div className="space-y-4">
              {agentsFile.agents.map((agent, idx) => {
                const testRes = testResults[agent.id];
                const isDefault = agentsFile.defaultAgentId === agent.id;
                return (
                  <div
                    key={idx}
                    className="space-y-3 rounded-lg border border-stone-200 bg-stone-50/50 p-4 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-zinc-700">
                        <input
                          type="radio"
                          name="defaultAgent"
                          checked={isDefault}
                          onChange={() =>
                            setAgentsFile((prev) =>
                              prev ? { ...prev, defaultAgentId: agent.id } : prev,
                            )
                          }
                        />
                        Default Agent
                      </label>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleTestAgent(agent, idx)}
                          disabled={testingId === agent.id || !agent.command.trim()}
                          className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-50"
                        >
                          {testingId === agent.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Zap className="h-3 w-3 text-amber-500" />
                          )}
                          Test Connection
                        </button>
                        {agentsFile.agents.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveAgent(idx)}
                            className="rounded-md p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600"
                            title="Remove agent"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">ID</label>
                        <input
                          type="text"
                          value={agent.id}
                          onChange={(e) => updateAgent(idx, { id: e.target.value })}
                          className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-800 outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">Display Name</label>
                        <input
                          type="text"
                          value={agent.name}
                          onChange={(e) => updateAgent(idx, { name: e.target.value })}
                          className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">Command</label>
                        <input
                          type="text"
                          value={agent.command}
                          onChange={(e) => updateAgent(idx, { command: e.target.value })}
                          placeholder="npx or agy"
                          className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-800 outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-500">
                          Arguments (space-separated)
                        </label>
                        <input
                          type="text"
                          value={agent.args.join(' ')}
                          onChange={(e) =>
                            updateAgent(idx, {
                              args: e.target.value
                                .split(/\s+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                          placeholder="-y @agentclientprotocol/codex-acp"
                          className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-800 outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>

                    {/* Per-agent Environment Variables (e.g. HTTP_PROXY / HTTPS_PROXY) */}
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setEnvExpanded((prev) => ({ ...prev, [idx]: !prev[idx] }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 hover:text-zinc-800"
                      >
                        {envExpanded[idx] ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>
                          Environment Variables
                          {Object.keys(agent.env ?? {}).length > 0
                            ? ` (${Object.keys(agent.env).length})`
                            : ''}
                        </span>
                      </button>

                      {envExpanded[idx] && (
                        <div className="mt-1.5">
                          <textarea
                            rows={4}
                            value={envDrafts[idx] ?? formatEnvMap(agent.env)}
                            onChange={(e) => handleEnvChange(idx, e.target.value)}
                            onBlur={() => handleEnvBlur(idx)}
                            placeholder={
                              'KEY=VALUE (one per line) or paste JSON object, e.g.:\nHTTP_PROXY=http://127.0.0.1:7890\nHTTPS_PROXY=http://127.0.0.1:7890\nNO_PROXY=localhost,127.0.0.1,::1'
                            }
                            className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-2 font-mono text-[11px] leading-relaxed text-zinc-800 outline-none placeholder:text-zinc-400 focus:border-blue-500"
                          />
                          {envErrors[idx] && (
                            <p className="mt-1 text-[11px] text-red-600">{envErrors[idx]}</p>
                          )}
                        </div>
                      )}
                    </div>

                    {testRes && (
                      <div
                        className={`rounded-md px-3 py-2 font-mono text-[11px] ${
                          testRes.ok
                            ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border border-red-200 bg-red-50 text-red-700'
                        }`}
                      >
                        {testRes.ok
                          ? `OK · ${testRes.agentName ?? agent.name}${testRes.agentVersion ? ` v${testRes.agentVersion}` : ''} · ACP v${testRes.protocolVersion} · loadSession=${testRes.loadSession}`
                          : `FAILED: ${testRes.error}`}
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleSaveAgents}
                  disabled={savingAgents}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingAgents ? 'Saving...' : 'Save Agents'}
                </button>
                {agentsMessage && <span className="text-xs text-zinc-500">{agentsMessage}</span>}
              </div>
            </div>
          ) : (
            <div className="text-xs text-zinc-400">Loading...</div>
          )}
        </section>

        {/* Google Drive Sync (drive.file) */}
        <section className="rounded-xl border border-stone-200 bg-white p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cloud className="h-4 w-4 text-zinc-500" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900">
                  Google Drive Manual Sync (<code className="font-mono text-xs">drive.file</code>)
                </h2>
                <p className="text-xs text-zinc-400">
                  Manual sync with MD5 verification includes PDFs, paper metadata, saved notes and folders. Chat logs and agent scratch files stay local.
                </p>
              </div>
            </div>

            {syncStatus?.connected && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Connected{syncStatus.accountEmail ? ` (${syncStatus.accountEmail})` : ''}
              </span>
            )}
          </div>

          {syncStatus ? (
            <div className="space-y-4 text-xs">
              <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 leading-relaxed text-zinc-600">
                <div className="mb-1.5 font-semibold text-zinc-800">
                  Self-Hosted Google Cloud OAuth Setup (Compliant Least-Privilege)
                </div>
                <ul className="list-disc space-y-1 pl-4">
                  <li>
                    Authorized redirect URI:{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 ring-1 ring-stone-200">
                      {syncStatus.redirectUri}
                    </code>
                  </li>
                  <li>
                    Requested scope (non-sensitive, app-created folder only):{' '}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 ring-1 ring-stone-200">
                      {syncStatus.scope}
                    </code>
                  </li>
                  <li>
                    Tip: In Google Cloud Console → OAuth consent screen, publish the app as{' '}
                    <strong>In Production</strong> for personal use (non-sensitive{' '}
                    <code className="font-mono">drive.file</code> requires no CASA audit and prevents the 7-day Testing refresh token expiry).
                  </li>
                </ul>
              </div>

              <form onSubmit={handleSaveSyncCreds} className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                      GCP OAuth Client ID
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="1234567890-xxxx.apps.googleusercontent.com"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-800 outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                      GCP OAuth Client Secret
                    </label>
                    <input
                      type="password"
                      required={!syncStatus.hasClientSecret}
                      placeholder={
                        syncStatus.hasClientSecret
                          ? '•••••••• (saved; enter new value to replace)'
                          : 'GOCSPX-...'
                      }
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                      className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-800 outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingSync || !clientId.trim() || !clientSecret.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingSync ? 'Saving...' : 'Save Credentials'}
                  </button>

                  {syncStatus.configured && !syncStatus.connected && (
                    <button
                      type="button"
                      onClick={() => void handleConnectDrive()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Connect Google Drive
                    </button>
                  )}

                  {syncStatus.connected && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleRunSyncNow()}
                        disabled={runningSync}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${runningSync ? 'animate-spin' : ''}`} />
                        {runningSync ? 'Syncing...' : 'Sync Now'}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDisconnectDrive()}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        <Unlink className="h-3.5 w-3.5" />
                        Disconnect
                      </button>
                    </>
                  )}
                </div>
              </form>

              {syncMsg && (
                <div
                  className={`rounded-lg border px-3 py-2 ${
                    syncMsg.isError
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  }`}
                >
                  {syncMsg.text}
                </div>
              )}

              {latestReport && (
                <div className="rounded-lg border border-stone-200 bg-stone-50/70 p-3 text-zinc-600">
                  <div className="flex items-center justify-between font-medium text-zinc-800">
                    <span>Last Sync Summary</span>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {new Date(latestReport.finishedAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="mt-1.5 font-mono text-[11px]">
                    Uploaded: {latestReport.uploadedPapers} · Downloaded:{' '}
                    {latestReport.downloadedPapers} · Updated: {latestReport.updatedMetadata} ·
                    Deleted: {latestReport.deletedPapers} · Papers with note updates:{' '}
                    {latestReport.syncedNotePapers} · Papers with conflicting notes:{' '}
                    {latestReport.noteConflicts.length} · Local/Cloud:{' '}
                    {latestReport.localActiveCount}/{latestReport.remoteActiveCount} · Consistent:{' '}
                    {latestReport.consistent ? 'YES' : 'NO'}
                  </div>
                  {latestReport.noteConflicts.filter((item) => item.recovered).map(({ paperId, title }) => (
                    <a key={paperId} download
                      href={`/api/papers/${encodeURIComponent(paperId)}/notes/recovery`}
                      className="mt-2 block truncate text-amber-900 underline">
                      Download recovered notes · {title}
                    </a>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-zinc-400">Loading...</div>
          )}
        </section>
      </main>
    </div>
  );
}
