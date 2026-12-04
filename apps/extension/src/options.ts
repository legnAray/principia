const DEFAULT_SERVER_URL = 'http://127.0.0.1:4177';

const serverUrlInput = document.getElementById('serverUrl') as HTMLInputElement;
const apiTokenInput = document.getElementById('apiToken') as HTMLInputElement;
const saveBtn = document.getElementById('saveBtn') as HTMLButtonElement;
const testBtn = document.getElementById('testBtn') as HTMLButtonElement;
const statusEl = document.getElementById('status') as HTMLDivElement;

function setStatus(message: string, kind: 'ok' | 'err' | ''): void {
  statusEl.textContent = message;
  statusEl.className = kind;
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '') || DEFAULT_SERVER_URL;
}

async function load(): Promise<void> {
  const data = (await chrome.storage.local.get(['serverUrl', 'apiToken'])) as {
    serverUrl?: string;
    apiToken?: string;
  };
  serverUrlInput.value = data.serverUrl || DEFAULT_SERVER_URL;
  apiTokenInput.value = data.apiToken || '';
}

saveBtn.addEventListener('click', async () => {
  const serverUrl = normalizeUrl(serverUrlInput.value);
  const apiToken = apiTokenInput.value.trim();
  serverUrlInput.value = serverUrl;
  await chrome.storage.local.set({ serverUrl, apiToken });
  setStatus('Settings saved.', 'ok');
});

testBtn.addEventListener('click', async () => {
  const serverUrl = normalizeUrl(serverUrlInput.value);
  const apiToken = apiTokenInput.value.trim();
  setStatus('Testing connection...', '');

  try {
    const res = await fetch(`${serverUrl}/api/auth/verify`, {
      method: 'GET',
      headers: {
        'X-Principia-Token': apiToken,
      },
    });
    if (res.ok) {
      const json = (await res.json()) as { version?: string };
      setStatus(`Connected to Principia v${json.version ?? '0.1.0'} — token valid!`, 'ok');
    } else if (res.status === 401) {
      setStatus('Server reachable, but X-Principia-Token is invalid.', 'err');
    } else {
      setStatus(`Unexpected HTTP status: ${res.status}`, 'err');
    }
  } catch {
    setStatus(`Could not reach ${serverUrl}. Is Principia running?`, 'err');
  }
});

void load();
