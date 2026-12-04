import { parseArxivId, type PaperMeta } from '@principia/shared';

const DEFAULT_SERVER_URL = 'http://127.0.0.1:4177';

interface StoredConfig {
  serverUrl?: string;
  apiToken?: string;
}

function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function normalizeServerUrl(raw?: string): string {
  const trimmed = (raw || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_SERVER_URL;
}

async function getConfig(): Promise<{ serverUrl: string; apiToken: string }> {
  const data = (await chrome.storage.local.get(['serverUrl', 'apiToken'])) as StoredConfig;
  return {
    serverUrl: normalizeServerUrl(data.serverUrl),
    apiToken: (data.apiToken || '').trim(),
  };
}

function render(html: string): void {
  const el = document.getElementById('content');
  if (el) el.innerHTML = html;
}

function bindOpenUrl(btnId: string, url: string): void {
  document.getElementById(btnId)?.addEventListener('click', () => {
    void chrome.tabs.create({ url });
  });
}

function bindOpenOptions(btnId: string): void {
  document.getElementById(btnId)?.addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
  });
}

async function main(): Promise<void> {
  bindOpenOptions('open-options');

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabUrl = tabs[0]?.url ?? '';
  const arxivId = parseArxivId(tabUrl);

  if (!arxivId) {
    render(`
      <p class="status-title">Not an arXiv paper page</p>
      <p class="status-sub">Open an arXiv abstract or PDF page (e.g. <span class="mono">arxiv.org/abs/...</span>) to import it into Principia.</p>
      <div class="actions">
        <button id="btn-opts" class="btn btn-secondary" type="button">Extension Options</button>
      </div>
    `);
    bindOpenOptions('btn-opts');
    return;
  }

  const { serverUrl, apiToken } = await getConfig();
  if (!apiToken) {
    render(`
      <p class="status-title warn">API token required</p>
      <p class="status-sub">Copy your local <span class="mono">X-Principia-Token</span> from Principia Settings and save it in Extension Options.</p>
      <div class="actions">
        <button id="btn-opts" class="btn" type="button">Open Options</button>
      </div>
    `);
    bindOpenOptions('btn-opts');
    return;
  }

  render(`
    <p class="status-title"><span class="spinner"></span>Importing arXiv:${escapeHtml(arxivId)}...</p>
    <p class="status-sub">Fetching earliest submission metadata and latest PDF from arXiv.</p>
  `);

  try {
    const res = await fetch(`${serverUrl}/api/papers/import-arxiv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Principia-Token': apiToken,
      },
      body: JSON.stringify({ input: tabUrl }),
    });

    const data = (await res.json().catch(() => null)) as
      | (PaperMeta & { error?: string; code?: string; paper?: PaperMeta })
      | null;

    if (res.status === 201 && data?.id) {
      const readerUrl = `${serverUrl}/papers/${encodeURIComponent(data.id)}`;
      render(`
        <p class="status-title ok">Imported into Principia</p>
        <p class="status-sub"><strong>${escapeHtml(data.title)}</strong></p>
        <p class="status-sub mono" style="margin-top:4px;">Date: ${escapeHtml(data.publishedDate)} · arXiv:${escapeHtml(arxivId)}</p>
        <div class="actions">
          <button id="btn-open" class="btn" type="button">Open in Principia</button>
        </div>
      `);
      bindOpenUrl('btn-open', readerUrl);
      return;
    }

    if (res.status === 409 && data?.code === 'ALREADY_EXISTS' && data.paper) {
      const readerUrl = `${serverUrl}/papers/${encodeURIComponent(data.paper.id)}`;
      render(`
        <p class="status-title warn">Already in library</p>
        <p class="status-sub">${escapeHtml(data.paper.title)}</p>
        <p class="status-sub mono" style="margin-top:4px;">Date: ${escapeHtml(data.paper.publishedDate)}</p>
        <div class="actions">
          <button id="btn-open" class="btn" type="button">Open in Principia</button>
        </div>
      `);
      bindOpenUrl('btn-open', readerUrl);
      return;
    }

    if (res.status === 401) {
      render(`
        <p class="status-title err">Invalid API token</p>
        <p class="status-sub">Your saved <span class="mono">X-Principia-Token</span> was rejected by the local Principia server.</p>
        <div class="actions">
          <button id="btn-opts" class="btn" type="button">Update Token</button>
        </div>
      `);
      bindOpenOptions('btn-opts');
      return;
    }

    render(`
      <p class="status-title err">Import failed (${res.status})</p>
      <p class="status-sub">${escapeHtml(data?.error || 'Unexpected server error.')}</p>
    `);
  } catch {
    render(`
      <p class="status-title err">Cannot reach Principia</p>
      <p class="status-sub">Make sure your local Principia server is running at <span class="mono">${escapeHtml(serverUrl)}</span>.</p>
      <div class="actions">
        <button id="btn-opts" class="btn btn-secondary" type="button">Check Options</button>
      </div>
    `);
    bindOpenOptions('btn-opts');
  }
}

void main();
