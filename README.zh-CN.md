# Principia

[English](./README.md) | **简体中文**

> **Principia** — 面向科研人员的本地优先（Local-first）论文库、纯净 PDF 阅读器与原生 ACP 本地 AI 工作台。

## 核心功能

- **两种简洁的论文入库方式**：
  - **arXiv 浏览器插件（Chrome / Chromium）**：在 `arxiv.org/abs/...` 或 `/pdf/...` 页面一键收藏，自动抓取最早的 v1 发布日期（`<published>`）并下载最新 PDF。
  - **本地 PDF 导入**：支持填写本地文件路径复制导入，或通过文件选择器上传。
- **零延迟本地文献库**：
  - 所有论文统一保存在本地 `~/PrincipiaLibrary`，按论文标题自动命名为 `<论文标题>.pdf`，不绑定私有数据库或格式。
  - 支持多级**文件夹**、点击已有**标签**快速复用、**阅读状态**管理（Not Reading / To Read / In Progress / Read），以及基于本地 SQLite FTS5 的即时全文搜索。
- **纯净 PDF 阅读器 + 原生本地 AI 陪读**：
  - 无干扰 PDF.js 阅读器，内置本地离线 WASM / CMap / ICC / 标准字体资源（完整支持 JPEG 2000 论文插图、扫描件与中日韩字体），支持缩放、适宽、目录大纲、页内搜索（`Ctrl+F`）和自动记忆阅读页码。
  - 点击 **Notes → New note** 在 PDF 旁写笔记。首行作为标题，输入时直接显示标题样式和数学公式。点击关联页码可跳回原文。
  - 点击 **Chat** 打开可拖拽调整宽度的侧边对话栏：默认停留在历史对话列表（不自动启动进程），点击 **New Chat** 或打开历史对话按需启动。
  - 直接在当前论文目录内调用本机已登录的 ACP Agent（**Codex**、**Antigravity** 或任意自定义 ACP 运行时），无需手动上传 PDF，完整保留原生模型切换、思考强度、快速模式、权限审批等设置，并支持 **`Ctrl+V` 直接粘贴截图**、拖拽传图和点击大图预览。
- **可控的手动 Google Drive 同步（`drive.file`）**：
  - 仅使用最小权限的 `drive.file` scope（OAuth 2.0 + PKCE，自建个人凭据，不经过任何第三方中转服务器）。
  - 同步论文 PDF、元数据、已保存的笔记和文件夹结构，并进行 MD5 校验。聊天记录、聊天图片、本地 token 和 AI 临时文件仅保留在本机。

---

## 平台支持与前置条件

| 平台 | 支持情况 | 说明 |
| :--- | :--- | :--- |
| **Linux（Ubuntu 等）** | 已实测支持 | 主要开发与日常使用环境 |
| **macOS** | 理论兼容（未实测） | 标准 POSIX + Node 22+ + Chromium，暂未在 macOS 实机验证 |
| **Windows** | 请使用 **WSL2** | 原生 Windows 尚未适配（`which` / `npx` 启动兼容问题），在 WSL2 内可按 Linux 运行 |

### 环境要求
- **Node.js >= 22.13**（推荐 Node 22 LTS 或 24+，需要内置 `node:sqlite`）
- Chrome / Edge / Brave 等 Chromium 内核浏览器（用于可选的 arXiv 扩展）
- 至少安装并登录好一个本地 ACP 兼容 CLI Agent，例如：
  - **Codex CLI**（`codex`，通过 `@agentclientprotocol/codex-acp` 桥接）
  - **Antigravity**（`agy acp`）

---

## 快速开始

```bash
git clone https://github.com/legnAray/principia.git
cd principia
npm ci
npm run build
npm start
```

启动后浏览器打开 **http://127.0.0.1:4177** 即可使用。

- **数据目录**：默认 `~/PrincipiaLibrary`（可通过环境变量 `PRINCIPIA_DATA_DIR` 修改）
- **端口**：默认 `4177`（可通过 `PRINCIPIA_PORT` 修改；修改端口后，浏览器插件中的 `Local Server URL` 和 Google OAuth 回调地址里的端口号也需要对应修改）
- **需要代理访问 arXiv / Google Drive 时**：启动时请加上 `NODE_USE_ENV_PROXY=1`（确保 Node 内置 `fetch` 也走代理）：
  ```bash
  NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 npm start
  ```

### 开发模式

```bash
npm run dev
```

同时启动 Fastify 后端（`http://127.0.0.1:4177`）与 Vite 前端开发服务（`http://127.0.0.1:5177`）。

---

## 配置本地 ACP Agent

Principia 在 **Settings → Local ACP Agents** 中默认预置了 **Codex** 和 **Antigravity**：

| Agent | Command | Arguments |
| :--- | :--- | :--- |
| **Codex** | `npx` | `-y @agentclientprotocol/codex-acp` |
| **Antigravity** | `agy` | `acp` |

1. 请先确保你已经在终端安装并完成 `codex` 或 `agy` 的账号登录。
2. 进入 **Settings → Local ACP Agents** 选择默认 Agent。
3. 如果某个 Agent 需要单独配置代理或其他环境变量（如 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`），展开该 Agent 下的 **Environment Variables**，按行填写 `KEY=VALUE` 或直接粘贴 JSON 对象后保存。
4. 点击 **Test Connection** 确认 ACP 握手成功。

> **使用提示**：
> - **首次使用 Codex**：`npx -y @agentclientprotocol/codex-acp` 首次运行时需要在线下载适配包，会等待约 10–20 秒，属于正常现象。
> - **本地执行与权限确认**：ACP Agent 以本地进程运行在 `~/PrincipiaLibrary/papers/<paperId>/` 目录下（非云端沙盒）。当对话区弹出工具执行授权请求时，请确认命令内容后再点击 **Allow**。

---

## 安装 arXiv 浏览器插件（Chrome / Chromium）

1. 确保已执行过 `npm run build`（会生成 `apps/extension/dist`）。
2. 浏览器打开 `chrome://extensions`，开启右上角**开发者模式**，点击**加载已解压的扩展程序**，选择 `apps/extension/dist`。
3. 打开 Principia 的 **Settings** 页面，复制本地 `X-Principia-Token`。
4. 打开插件的 **选项（Options）** 页面，确认 `Local Server URL`（默认 `http://127.0.0.1:4177`），粘贴 Token 后点击 **Save Settings** → **Test Connection**。
5. 之后在任意 `https://arxiv.org/abs/...` 或 `https://arxiv.org/pdf/...` 页面点击工具栏上的 Principia 图标即可一键收藏入库。

---

## 配置 Google Drive 手动同步（可选）

同步功能完全可选，不配置也可 100% 纯本地使用。

### 第一台电脑配置
1. 前往 [Google Cloud Console](https://console.cloud.google.com/) 创建一个免费项目，并启用 **Google Drive API**。
2. 进入 **API 和服务 → OAuth 同意屏幕（Google Auth Platform）**，按外部应用完成基础配置，并在 **受众群体（Audience）→ 测试用户** 中添加你自己的 Gmail。
3. 在 **客户端（Clients）** 中创建一个 **OAuth 2.0 客户端 ID**（应用类型选 **Web 应用**），已获授权的重定向 URI 填写：
   ```text
   http://127.0.0.1:4177/api/sync/auth/callback
   ```
4. 将生成的 **Client ID** 和 **Client Secret** 填入 Principia 的 **Settings → Google Drive Manual Sync**，点击 **Save Credentials** → **Connect Google Drive** 完成授权，之后随时点击顶部 **Sync** 按钮同步即可。

### 第二台电脑恢复与多机同步
1. 在新电脑上安装并启动 Principia。
2. 在 **Settings → Google Drive Manual Sync** 填入**同一套 Client ID 和 Client Secret**，并登录**同一个 Google 账号**。
3. 点击 **Sync**，即可拉取论文 PDF、元数据、文件夹、标签、阅读状态和已保存的笔记。

> **关于测试模式 7 天过期（`invalid_grant`）**：
> 当 Google Cloud OAuth 应用处于**测试（Testing）**状态时，Google 会让 `refresh_token` 在 **7 天后失效**，届时点击同步会报错 `invalid_grant`。
> - **快速恢复**：在 Settings 里直接点 **`Disconnect`**（不会清掉已保存的 Client ID 和 Secret），再点 **`Connect Google Drive`** 重新登录一次即可。
> - **彻底避免过期**：在 Google Auth Platform 的**品牌（Branding）**页补全应用首页和隐私政策网址后，在**受众群体**里将状态**发布应用**切换为正式版（`drive.file` 属于非敏感权限，个人自用无需过安全审计），随后回到 Principia 点一次 `Disconnect` 再重新连接即可获得长期有效的 token。

### 论文笔记与多设备同步

每篇论文可以添加多条子笔记。点击 **H1**、**H2** 或 **H3** 可设置当前段落的标题级别，也可以在行首输入 `#`、`##` 或 `###` 再按空格。用 `$x^2$` 写行内公式，单独一行写 `$$x^2$$` 可生成独立公式。也可以通过 **Σ** 插入公式，点击已排版的公式可修改 LaTeX。需要查看或编辑源码时，点击 **Markdown**。

停止输入 1.2 秒后，笔记会自动保存到本机。点击 **Save note** 或按 **Ctrl/Cmd+S** 可立即保存并继续编辑。未保存的草稿暂存在当前浏览器标签页。如果其他窗口已经改过原文，可以用 **Save as new note** 单独保留草稿。

- 在 PDF 中选中文字，点击 **Add to Notes** 即可摘录。点击摘录下方的页码可跳回原文，跨页摘录会分别标注页码。用 **Export Markdown** 下载当前笔记，在文献库点击 **Search notes** 搜索所有论文下已保存的笔记。
- 点击右上角的 **Notes** 或 **Chat** 切换右侧窗口。切换时会保留窗口宽度、笔记草稿和当前对话。点击旁边的侧栏图标即可收起或重新打开。点击回答下方的 **Add to Notes** 可以新建笔记，或核对后追加到打开的笔记。点击 **Attach note** 或 **Attach selection** 可将当前笔记或选中段落附在下一条消息中，包含尚未保存的文字。
- 支持 HTTP MCP 的陪读助手可在对话期间列出、读取当前论文下已保存的笔记。可以试着说「把刚才讨论的局限性追加到方法笔记里」。新建、修改和删除建议都会先显示在 **Review note changes** 中，确认后才会保存。若原文已变动，旧建议无法覆盖新版。助手读取或你主动附加的文字可能会发给模型服务商。上述范围只适用于笔记工具，助手已有的文件和终端权限仍然有效。
- 通过 **Note history** 比较、恢复旧版本。误删后，从笔记列表打开历史，点击 **Restore as copy** 恢复为新笔记。本机每条笔记最多保留 30 个历史版本，每篇论文合计最多 200 个。清空本机历史会保留现有笔记。
- 确认助手的建议后，Chat 会显示 **Applied**。重新打开聊天，或在保存响应丢失后重试，都不会重复新建笔记。
- 删除整篇论文会清除笔记和历史。如果另一台设备写了删除方尚未见过的笔记，发现冲突的设备会在本机保留这些版本和相关历史。可从同步报告下载 Markdown，也可打开 **Search notes**，留空搜索框后下载。恢复副本只保存在本机。同步前请更新每台设备。

在第一台电脑上点击 **Sync**，再到第二台电脑上点击 **Sync**。如果两台设备离线编辑了同一条笔记，同步报告会列出相关论文。点击论文可查看两个版本，核对后删除不需要的版本。删除只针对当前看到的版本，另一台设备同时做出的新修改会保留。如果两台设备同时发起同步，再同步一次即可获取对方的更新。

笔记格式参考 Zotero 子笔记模型，使用 `itemType`、`parentItem` 和以转义 HTML 段落保存的 `note` 字段。笔记使用 Principia 自己的标识符，不访问 Zotero 文献库。请在各设备使用支持 Notes 的版本，旧版会忽略单独的笔记文件。

---

## 本地数据目录结构

所有用户数据均保存在 `~/PrincipiaLibrary`（与源码仓库完全分离）：

```text
~/PrincipiaLibrary/
├── papers/
│   └── <paperId>/
│       ├── <论文标题>.pdf          # 会同步到 Google Drive（MD5 校验）
│       ├── .meta/meta.json         # 会同步（标题、作者、文件夹、标签、阅读状态）
│       ├── .meta/notes.json        # 会同步（子笔记、关联页码和已移除版本的编号）
│       └── ...                     # AI 在该目录生成的草稿/脚本仅保留在本地
├── .meta/
│   └── taxonomy.json               # 会同步（多级文件夹结构）
└── .local/                         # 严格仅限本地 — 永不同步
    ├── chats/                      # 本地聊天记录与粘贴的图片附件
    ├── index.sqlite                # 本地全文搜索缓存（可在 Settings 点击 Rebuild Index 重建）
    ├── agents.json                 # 本地 ACP Agent 配置与环境变量
    ├── note-history/               # 仅保留在本机的旧版和已删除笔记
    ├── recovered-notes/            # 删除论文时其他设备并发修改的笔记，仅保留在本机
    ├── reading-progress.json       # 每篇论文的上次阅读页码
    ├── server-token                # 扩展认证 Token（chmod 0600）
    └── google-oauth.json           # Google OAuth 凭据与 Token（chmod 0600）
```

---

## 常见问题排查

- **开代理后 arXiv 导入或同步仍然超时**：请确认启动命令包含 `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:<端口> npm start`。如果是某个本地 AI Agent（如 `agy`）需要代理，请在 **Settings → Local ACP Agents → Environment Variables** 里为该 Agent 单独配置 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`。
- **手动动过磁盘目录后搜索结果不同步**：在 **Settings** 里点一次 **Rebuild Index** 即可从磁盘重建 SQLite 索引。
- **同步提示 `invalid_grant`**：授权已过期（通常是测试模式满 7 天），在 **Settings** 里点 `Disconnect` 后重新 `Connect Google Drive` 即可。
- **启动报错找不到 `node:sqlite`**：请升级 Node.js 至 **22.13+** 或 **24+**。

---

## 测试

```bash
npm run typecheck
npm test
```

---

## 许可协议（License）

Principia 采用 **[PolyForm Noncommercial License 1.0.0](./LICENSE)**（`PolyForm-Noncommercial-1.0.0`）协议发布：

- **允许**：个人学习、学术科研、高校与公共研究机构及其他非商业用途免费使用、修改和分享。
- **禁止**：未经作者明确书面授权，不得用于任何商业用途。

> Required Notice: Copyright 2026 legnAray (https://github.com/legnAray/principia)
