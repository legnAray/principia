# Principia

**English** | [简体中文](./README.zh-CN.md)

> **Principia** — Local-first academic paper library, pure PDF reader, and native ACP (Agent Client Protocol) workspace for CS / AI / STEM researchers.

## Features

- **Two Clean Import Paths**:
  - **arXiv Browser Extension (Chrome / Chromium)**: one-click save from `arxiv.org/abs/...` or `/pdf/...` (captures the earliest v1 `<published>` date + latest PDF).
  - **Manual Local PDF Import**: copy from a local filesystem path or upload via file picker.
- **Zero-Latency Local Library**:
  - Full local storage under `~/PrincipiaLibrary`, organized with nested **folders**, clickable existing **tags**, and **read status** (`Not Reading`, `To Read`, `In Progress`, `Read`).
  - PDFs live in isolated per-paper directories and are automatically named after the paper title (`<Title>.pdf`).
  - Instant full-text search via a rebuildable local SQLite FTS5 cache.
- **Pure PDF Reader + Native ACP Chat**:
  - Distraction-free PDF.js reader with locally bundled WASM / CMap / ICC / standard font assets (offline JPEG 2000 & scanned PDF decoding), zoom, fit-width, outline/TOC, in-PDF search (`Ctrl+F`), and automatic reading-page persistence.
  - Choose **Notes → New note** to write a note alongside the PDF. The first line is the title. Headings and formulas appear as you type. Click the linked page to return to the passage.
  - Click **Chat** to open a resizable side drawer showing previous conversations (idle until you click **New Chat** or resume one). Each session runs your unmodified local ACP agent (`codex`, `agy`, or any custom ACP runtime) directly inside that paper's directory (`cwd`), preserving native harness controls (model, reasoning effort, fast mode, approval mode), screenshot/image paste (`Ctrl+V`, drag-and-drop, or picker), and collapsible tool-call timelines.
- **Compliant Manual Google Drive Sync (`drive.file`)**:
  - Explicit **Sync** button backed by Google Drive API with least-privilege `drive.file` scope (OAuth 2.0 + PKCE, self-hosted credentials, zero relay servers).
  - Syncs PDFs, paper metadata, saved notes and the folder tree with MD5 verification. Chats, pasted chat images, tokens and agent scratch files stay local.

---

## Platform Support & Prerequisites

| Platform | Status | Notes |
| :--- | :--- | :--- |
| **Linux (Ubuntu, etc.)** | Supported (tested) | Primary development and daily-driver environment |
| **macOS** | Likely compatible (untested) | Standard POSIX + Node 22+ + Chromium; not yet verified on macOS hardware |
| **Windows** | Use **WSL2** | Native Windows is not yet supported (`which` / `npx` spawn behavior); runs cleanly inside WSL2 |

### Requirements
- **Node.js >= 22.13** (recommended: Node 22 LTS or 24+; required for built-in `node:sqlite`)
- A Chromium-based browser (Chrome, Edge, Brave, etc.) for the optional arXiv MV3 extension
- At least one locally installed and already signed-in ACP-compatible CLI agent:
  - **Codex CLI** (`codex`, invoked via `@agentclientprotocol/codex-acp`)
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

- **Data directory**: defaults to `~/PrincipiaLibrary` (override with `PRINCIPIA_DATA_DIR`)
- **Port**: defaults to `4177` (override with `PRINCIPIA_PORT`; if you change it, also update the extension's **Local Server URL** and your Google OAuth redirect URI to match)
- **Behind a proxy**: if your network requires a proxy for arXiv or Google Drive, include `NODE_USE_ENV_PROXY=1` so Node's built-in `fetch` also routes through your proxy:
  ```bash
  NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 npm start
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

1. Make sure you have already installed and signed in to `codex` or `agy` in your terminal first.
2. Open **Settings → Local ACP Agents** and choose your **Default Agent**.
3. If an agent needs proxy or custom environment variables (e.g., `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`), expand **Environment Variables** under that agent and enter `KEY=VALUE` lines or paste a JSON object directly, then save.
4. Click **Test Connection** to verify the ACP handshake.

> **Notes**:
> - **First Codex run**: `npx -y @agentclientprotocol/codex-acp` downloads the adapter on first use and may take 10–20 seconds.
> - **Local execution & permissions**: ACP agents run directly as local processes inside `~/PrincipiaLibrary/papers/<paperId>/` (not in a remote sandbox). Always review inline permission prompts before clicking **Allow**.

---

## Loading the arXiv Browser Extension (Chrome / Chromium)

1. Run `npm run build` first (generates `apps/extension/dist`).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `apps/extension/dist`.
3. In Principia **Settings**, copy your local `X-Principia-Token`.
4. Open the extension's **Options** page, confirm **Local Server URL** (default `http://127.0.0.1:4177`), paste the token, and click **Save Settings** → **Test Connection**.
5. On any `https://arxiv.org/abs/...` or `https://arxiv.org/pdf/...` page, click the Principia toolbar icon to save the paper directly into your library.

---

## Setting Up Google Drive Sync (Optional)

Sync is completely optional—Principia works 100% locally without it.

### First Computer
1. Create a free project in [Google Cloud Console](https://console.cloud.google.com/) and enable **Google Drive API**.
2. Open **Google Auth Platform → Branding** (External) and add your Gmail under **Audience → Test users**.
3. Under **Clients**, create an **OAuth 2.0 Client ID** (type: **Web application**) with authorized redirect URI:
   ```text
   http://127.0.0.1:4177/api/sync/auth/callback
   ```
4. In Principia **Settings → Google Drive Manual Sync**, paste your **Client ID** and **Client Secret**, click **Save Credentials** → **Connect Google Drive**, and use the top-bar **Sync** button whenever you want to reconcile local and cloud libraries.

### Second Computer (Restore / Multi-Machine Sync)
1. Install and start Principia on the second machine.
2. Paste the **same OAuth Client ID and Client Secret** into **Settings → Google Drive Manual Sync** and sign in with the **same Google account**.
3. Click **Sync** to download PDFs, metadata, folders, tags, reading statuses and saved notes.

> **7-day `invalid_grant` expiry in Testing mode**:
> While your Google Cloud OAuth app is in **Testing** status, Google expires refresh tokens after **7 days**, causing `Sync` to report `invalid_grant`.
> - **Quick recovery**: click **Disconnect** (your saved Client ID & Secret are kept) → **Connect Google Drive** to re-authorize.
> - **Permanent fix**: fill in the required Branding fields (homepage & privacy policy URLs) in Google Auth Platform, click **Publish App** to switch to **In Production** (personal use with non-sensitive `drive.file` does not require verification/CASA), then **Disconnect → Connect** once in Principia to obtain a long-lived refresh token.

### Working with paper notes

Each paper can have multiple child notes. Use **H1**, **H2** or **H3** to format the current paragraph, or type `#`, `##` or `###` followed by a space. Write `$x^2$` inline or `$$x^2$$` on its own line. **Σ** inserts a formula, and clicking a formula lets you edit its LaTeX. **Markdown** opens the optional source editor.

Notes save locally after you pause for 1.2 seconds. **Save note** or **Ctrl/Cmd+S** saves immediately and keeps the editor open. The browser keeps an unsaved draft in the current tab. If another window has changed the note, **Save as new note** preserves your draft separately.

- Select PDF text and choose **Add to Notes**. The quote includes a link back to each source page. Use **Export Markdown** to download the open note. **Search notes** in the library finds text in saved notes across papers.
- Switch between **Notes** and **Chat** in the top-right corner. The sidebar keeps its width, your draft and the current conversation. Use the panel icon to collapse or reopen it. Use **Add to Notes** under an answer to create a note or review an addition to the open note. **Attach note** or **Attach selection** includes the chosen text in your next message, even if it is still a draft.
- Agents that support HTTP MCP can list and read saved notes for the current paper during a chat turn. Try “Append the main limitation to my methods note.” Check **Review note changes** before saving a proposed creation, edit or deletion. A stale proposal cannot replace a newer revision. Note text read by an agent or attached to a message may reach its model provider. The paper restriction applies to these tools. Your agent’s own file and terminal permissions still apply.
- Use **Note history** to compare or restore a previous version. To recover a deleted note, open history from the note list and select **Restore as copy**. This device keeps up to 30 versions per note and 200 per paper. Clearing local history leaves current notes intact.
- After you confirm an assistant suggestion, Chat shows **Applied**. Reopening the conversation or retrying a save after a lost response does not create another copy.
- Deleting a paper clears its notes and history. If another device wrote notes the deleting device hadn't seen, sync saves those versions and their available history on the device detecting the conflict. Download them as Markdown in the sync report or open **Search notes** with an empty query. These recovery copies stay local. Update each device before syncing.

Run **Sync** on the first computer, then on the second. The sync report links to papers with conflicting edits. If both devices edited the same note offline, compare the marked versions and delete the one you no longer need. Deleting a note removes the version you saw. A concurrent edit on another device survives. If both devices sync at the same time, sync again to pick up the other device’s changes.

The file format follows Zotero’s child-note model (`itemType`, `parentItem`, escaped HTML paragraphs in `note`). Principia uses its own IDs and never accesses a Zotero library. Use a version with Notes on each device. Older versions ignore the separate notes file.

---

## Local Data Layout

All user data lives in `~/PrincipiaLibrary` (never inside the source repository):

```text
~/PrincipiaLibrary/
├── papers/
│   └── <paperId>/
│       ├── <Paper Title>.pdf       # Synced to Google Drive (MD5 verified)
│       ├── .meta/meta.json         # Synced (title, authors, folders, tags, readStatus)
│       ├── .meta/notes.json        # Synced child notes, page links and retired revision IDs
│       └── ...                     # Any agent scratch files stay local only
├── .meta/
│   └── taxonomy.json               # Synced (nested folder tree)
└── .local/                         # Strictly local — NEVER synced
    ├── chats/                      # Local chat transcripts & pasted image attachments
    ├── index.sqlite                # Rebuildable FTS5 search index (Settings → Rebuild Index)
    ├── agents.json                 # Local ACP agent commands & env vars
    ├── note-history/               # Previous and deleted note versions on this device
    ├── recovered-notes/            # Local copies of concurrent edits to deleted papers
    ├── reading-progress.json       # Last-read page per paper
    ├── server-token                # Local extension API token (chmod 0600)
    └── google-oauth.json           # Local OAuth credentials & tokens (chmod 0600)
```

---

## Troubleshooting

- **arXiv import or Google Drive fails behind a proxy**: restart Principia with `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:<port> npm start`. If an ACP agent itself needs a proxy (e.g. `agy`), configure `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` inside **Settings → Local ACP Agents → Environment Variables**.
- **Search results out of sync after manual disk edits**: open **Settings** and click **Rebuild Index**.
- **`Sync` reports `invalid_grant`**: your Google OAuth refresh token expired (usually 7-day Testing mode). Click **Disconnect** then **Connect Google Drive** in **Settings**.
- **Server won't start on Node < 22.13**: Principia uses Node's built-in `node:sqlite`; upgrade to Node 22 LTS (22.13+) or Node 24+.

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
