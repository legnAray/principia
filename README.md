# Principia

> **Principia** — Local-first academic paper library, pure PDF reader, and native ACP (Agent Client Protocol) workspace for CS / AI / STEM researchers.

## Features

- **Two Clean Import Paths**:
  - **arXiv Chromium Extension**: one-click save from `arxiv.org/abs/...` or `/pdf/...` (captures the earliest v1 `<published>` date + latest PDF).
  - **Manual Local PDF Import**: copy from a local filesystem path or upload via file picker.
- **Zero-Latency Local Library**:
  - Full local storage under `~/PrincipiaLibrary`, organized with nested **folders**, clickable **tags**, and **read status** (`Not Reading`, `To Read`, `In Progress`, `Read`).
  - PDFs are stored in isolated per-paper directories and automatically named after the paper title (`<Title>.pdf`).
  - Instant full-text search via a rebuildable local SQLite FTS5 cache.
- **Pure PDF Reader + Native ACP Chat**:
  - Distraction-free PDF.js reader with local WASM/CMap/ICC support (JPEG 2000 & scanned PDFs), zoom, fit-width, outline/TOC, in-PDF search (`Ctrl+F`), and automatic page persistence.
  - Click **Chat** to open a resizable side drawer running your unmodified local ACP agent (`codex`, `agy`, or any custom ACP runtime) directly inside that paper's directory (`cwd`), with native harness settings (model, reasoning effort, fast mode, approval mode), screenshot/image paste (`Ctrl+V` / drag-and-drop), and collapsible tool-call timelines.
- **Compliant Manual Google Drive Sync (`drive.file`)**:
  - Explicit **Sync** button backed by Google Drive API with least-privilege `drive.file` scope (OAuth 2.0 + PKCE, self-hosted credentials, zero relay servers).
  - Strictly syncs only `<Title>.pdf`, paper metadata (folders, tags, read status), and folder taxonomy with MD5 checksum verification—local chat logs, pasted chat images, and agent-created files are never uploaded.

---

## Prerequisites (Ubuntu / Linux)

- **Node.js >= 22.13** (recommended: Node 22 LTS or 24+; required for built-in `node:sqlite`)
- At least one locally installed and signed-in ACP-compatible CLI agent, such as:
  - **Codex CLI** (`codex`, used via `@agentclientprotocol/codex-acp`)
  - **Antigravity** (`agy acp`)

---

## Quick Start

```bash
git clone https://github.com/legnAray/principia.git
cd principia
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:4177** in your browser.

- Default data directory: `~/PrincipiaLibrary` (override with `PRINCIPIA_DATA_DIR`)
- Default port: `4177` (override with `PRINCIPIA_PORT`)
- If your network requires a proxy to access arXiv or Google Drive, launch with proxy env vars:
  ```bash
  HTTPS_PROXY=http://127.0.0.1:7890 npm start
  ```

### Development Mode

```bash
npm run dev
```
Starts the Fastify backend on `http://127.0.0.1:4177` and Vite dev server on `http://127.0.0.1:5177` with API & WebSocket proxying.

---

## Configuring ACP Agents

Principia pre-configures **Codex** and **Antigravity** in **Settings → Local ACP Agents**:

| Agent | Command | Arguments |
| :--- | :--- | :--- |
| **Codex** | `npx` | `-y @agentclientprotocol/codex-acp` |
| **Antigravity** | `agy` | `acp` |

Open **Settings → Local ACP Agents**, select your preferred **Default Agent**, optionally expand **Environment Variables** to set per-agent proxy or custom env vars (e.g. `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` in `KEY=VALUE` lines or pasted JSON), and click **Test Connection** to verify the ACP handshake.

---

## Loading the arXiv Browser Extension (Chrome / Chromium)

1. Ensure you have run `npm run build` (this generates `apps/extension/dist`).
2. Open `chrome://extensions` in Chrome or Chromium, enable **Developer mode**, and click **Load unpacked** → select `apps/extension/dist`.
3. In Principia, go to **Settings** and copy your local `X-Principia-Token`.
4. Open the extension's **Options** page, paste the token, and click **Save Settings** → **Test Connection**.
5. Open any `https://arxiv.org/abs/...` or `https://arxiv.org/pdf/...` page and click the Principia toolbar icon.

---

## Setting Up Google Drive Sync (Optional)

Sync is completely optional; Principia works 100% locally without it.

To enable cross-computer sync with your own Google Drive:
1. Create a free project in [Google Cloud Console](https://console.cloud.google.com/) and enable **Google Drive API**.
2. Configure **Google Auth Platform → Branding** (External) and add your Gmail under **Audience → Test users** (or publish to Production after providing homepage & privacy policy URLs).
3. Under **Clients**, create an **OAuth 2.0 Client ID** (type: **Web application**) with authorized redirect URI:
   ```text
   http://127.0.0.1:4177/api/sync/auth/callback
   ```
4. Paste the **Client ID** and **Client Secret** into Principia **Settings → Google Drive Manual Sync**, click **Save Credentials** → **Connect Google Drive**, and use the top-bar **Sync** button whenever you want to reconcile local and cloud libraries.

---

## Testing

```bash
npm run typecheck
npm test
```

---

## License

Principia is licensed under the **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (`PolyForm-Noncommercial-1.0.0`).

- **Permitted**: Personal study, academic research, educational institutions, public research organizations, and other noncommercial uses.
- **Not Permitted**: Commercial use without explicit written permission from the author.

> Required Notice: Copyright 2026 legnAray (https://github.com/legnAray/principia)
