# Copilot Spark — Architecture Reference

> **Last updated:** March 2026 · A GitHub Models API–powered app builder that generates complete React + Vite applications from natural language descriptions. Runs generated apps in either local Docker containers or Azure Container Apps (ACA) Dynamic Sessions.

---

## Table of Contents

- [Overview](#overview)
- [Project Structure](#project-structure)
- [Authentication](#authentication)
- [Code Generation Flow](#code-generation-flow)
- [Runtime Architecture](#runtime-architecture)
- [Docker Container Management](#docker-container-management)
- [ACA Dynamic Sessions](#aca-dynamic-sessions)
- [Auto-Fix Loop](#auto-fix-loop)
- [Token & Context Management](#token--context-management)
- [API Reference](#api-reference)
- [Client Architecture](#client-architecture)
- [Configuration](#configuration)
- [Running the Project](#running-the-project)

---

## Overview

### Docker Mode

```
┌─────────────┐   describe app   ┌──────────────┐  generate code  ┌───────────────────┐
│   Browser    │ ──────────────▶  │  Express API  │ ─────────────▶ │ GitHub Models API │
│  React/Vite  │   (SSE stream)  │  (port 3001)  │                │ (OpenAI-compat)   │
│  port 5174   │                  └──────┬───────┘                └───────────────────┘
└──────┬───────┘                         │
       │ iframe preview                  │ write files + manage container
       │                                 ▼
       │                          ┌──────────────┐
       └─────────────────────────▶│   Docker      │  Vite dev server
                                  │  Container    │  (port 4000+)
                                  └──────────────┘
```

### ACA Mode

```
┌─────────────┐   describe app   ┌──────────────┐  generate code  ┌───────────────────┐
│   Browser    │ ──────────────▶  │  Express API  │ ─────────────▶ │ GitHub Models API │
│  React/Vite  │   (SSE stream)  │  (port 3001)  │                │ (OpenAI-compat)   │
│  port 5174   │                  └──────┬───────┘                └───────────────────┘
└──────┬───────┘                         │
       │ iframe                          │ GET /__api/write (file updates)
       │                                 │ Azure DefaultAzureCredential
       │   ┌──────────────┐              ▼
       └──▶│ Preview Proxy │───▶ ACA Dynamic Sessions (per-project)
           │ (port 3002)  │     ┌──────────────────────────────┐
           └──────────────┘     │ aca-proxy (:5173) → Vite     │
                                │   (:5174) + spark-api plugin │
                                └──────────────────────────────┘
```

**Core loop:**
1. User describes an app in natural language
2. Server sends the description + existing file context to the GitHub Models API
3. The model returns structured JSON with complete file contents
4. Server writes files to disk and either:
   - **Docker mode:** starts/updates a local Docker container with bind-mounted source
   - **ACA mode:** pushes files to a remote ACA session via GET-based API
5. Browser shows a live preview via iframe (direct in Docker, proxied in ACA)
6. User iterates via continued chat — auto-fix handles build errors

---

## Project Structure

```
copilot-spark/
├── .env.example                    # Environment variable template
├── .gitignore
├── package.json                    # Root monorepo scripts (concurrently)
├── README.md                       # User-facing docs
├── ARCHITECTURE.md                 # ← This file
│
├── client/                         # React UI (Vite, port 5174)
│   ├── package.json                # react, react-dom, lucide-react, react-markdown
│   ├── vite.config.js              # Proxies /api → localhost:3001
│   ├── index.html
│   └── src/
│       ├── main.jsx                # ReactDOM root
│       ├── App.jsx                 # AuthGate → AppContent (sidebar + chat + preview)
│       ├── App.css                 # Dark theme, GitHub-inspired tokens
│       ├── components/
│       │   ├── AuthGate.jsx        # Token-check gate / setup instructions
│       │   ├── ChatPanel.jsx       # Messages + input + suggestion chips
│       │   ├── FilesPanel.jsx      # Code viewer panel (toggle: Preview ↔ Code)
│       │   ├── MessageBubble.jsx   # User/assistant/error message rendering
│       │   ├── PreviewPanel.jsx    # Iframe preview + toolbar (refresh, open in tab)
│       │   └── Sidebar.jsx         # Project list with status indicators
│       └── services/
│           ├── api.js              # REST + SSE: projects CRUD, chat streaming, activate
│           └── auth.js             # Auth status check
│
├── server/                         # Express API (port 3001)
│   ├── package.json                # express, cors, dockerode, dotenv, uuid
│   ├── config.js                   # Loads .env → config object
│   ├── index.js                    # Boot sequence + ACA preview proxy (port 3002)
│   ├── routes/
│   │   ├── auth.js                 # /api/auth/* — token status, available models
│   │   ├── chat.js                 # /api/chat/:id — SSE-streamed generation + auto-fix
│   │   └── projects.js             # /api/projects/* — CRUD, start/stop/activate, logs, files
│   └── services/
│       ├── copilot.js              # LLM: system prompt, streaming, JSON parsing, fix loop
│       ├── docker.js               # Docker container lifecycle, port management, error detection
│       ├── aca-sessions.js         # ACA Dynamic Sessions: allocation, file push, error detection
│       ├── runtime.js              # Runtime abstraction — selects Docker or ACA based on config
│       └── project.js              # Filesystem CRUD, conversation persistence (.spark.json)
│
├── infra/                          # Azure deployment scripts for ACA mode
│   ├── README.md                   # ACA deployment guide
│   ├── deploy.ps1                  # PowerShell: provision RG + ACR + ACA + Session Pool
│   ├── deploy.sh                   # Bash equivalent
│   ├── teardown.ps1                # PowerShell: delete resource group
│   └── teardown.sh                 # Bash equivalent
│
├── templates/
│   └── vite-react/                 # Scaffold copied into each new project
│       ├── Dockerfile              # Docker mode: node:20-alpine → npm install + vite
│       ├── Dockerfile.aca          # ACA mode: bakes deps + aca-proxy + spark-api plugin
│       ├── aca-proxy.cjs           # Reverse proxy: strips ?identifier= and ?api-version=
│       ├── spark-api-plugin.js     # Vite plugin: GET /__api/write, POST /__api/files, health
│       ├── vite.config.js          # Docker mode config (port 5173)
│       ├── vite.config.aca.js      # ACA mode config (port 5174, includes spark-api plugin)
│       ├── package.json            # Minimal: react, react-dom, vite
│       ├── index.html
│       └── src/
│           ├── App.jsx             # Placeholder
│           ├── App.css
│           └── main.jsx
│
└── workspace/                      # Generated projects (git-ignored)
    └── <project-uuid>/            # One folder per project, same structure as template
        ├── .spark.json             # Persisted metadata (name, conversation history)
        └── src/...
```

---

## Authentication

The app uses the **GitHub Models API** with a Personal Access Token (PAT) for authentication. This is a fully supported, public GitHub service.

### Setup

1. Create a [GitHub Personal Access Token](https://github.com/settings/tokens)
2. Add it to `.env` as `GITHUB_TOKEN=ghp_...`
3. The server checks for this token on startup

### Auth Status Flow

```
Client                    Server
  │ GET /api/auth/status    │
  │ ──────────────────────▶ │  Checks if GITHUB_TOKEN is set
  │                         │
  │ { status, message }     │
  │ ◀────────────────────── │
```

**Status values:** `authenticated` (token set) or `no-token` (needs setup)

### Using alternative backends

The endpoint is OpenAI-compatible, so you can swap in any provider:

```bash
# OpenAI direct
COPILOT_API_ENDPOINT=https://api.openai.com/v1/chat/completions
GITHUB_TOKEN=sk-...

# Azure OpenAI
COPILOT_API_ENDPOINT=https://YOUR.openai.azure.com/openai/deployments/YOUR-DEPLOY/chat/completions?api-version=2024-02-01
GITHUB_TOKEN=your-azure-key

# Ollama (local)
COPILOT_API_ENDPOINT=http://localhost:11434/v1/chat/completions
COPILOT_MODEL=llama3
GITHUB_TOKEN=unused
```

---

## Code Generation Flow

### End-to-end sequence for a user message:

```
1. User types message in ChatPanel
   └─▶ POST /api/chat/:projectId  { message: "Build a todo app", model: "gpt-4o" }

2. Server records message in conversation + reads current files from disk

3. Server calls copilotService.generateStream()
   ├─ _getApiConfig()  →  GitHub Models API config
   ├─ _buildMessages()  →  [system prompt, file snapshot, trimmed conversation]
   └─ fetch(endpoint, { stream: true })

4. SSE events stream back to client:
   ├─ event: status   →  "Asking Copilot to generate your app…"
   ├─ event: chunk    →  raw JSON tokens (not displayed)
   ├─ event: message  →  assistant's human-readable explanation
   ├─ event: status   →  "Writing 2 file(s)…"
   ├─ event: files    →  { files: ["src/App.jsx", "src/App.css"] }
   ├─ event: status   →  "Starting development server…" (or "Pushing updated files…")
   ├─ event: status   →  { type: 'ready', previewUrl }
   └─ event: done

5. Client sets iframe src → live preview appears
```

### JSON Response Format

The model is instructed to return exactly:

```json
{
  "message": "Brief explanation of what was built/changed.",
  "files": {
    "src/App.jsx": "...complete file content...",
    "src/App.css": "...complete file content..."
  },
  "dependencies": {}
}
```

### Key System Prompt Rules

- **Single-file preference:** All components go in `src/App.jsx` to avoid missing-file errors
- Always include both `src/App.jsx` and `src/App.css`
- Never modify `vite.config.js`, `index.html`, or `src/main.jsx`
- Complete file contents only — no placeholders
- Prefer inline styles to minimize response size

### JSON Parsing (3-layer fallback)

1. **Direct parse** — `JSON.parse()` on the raw response
2. **Sanitize & parse** — Fix invalid escape sequences (`\S` → `\\S`) then parse
3. **Regex extraction** — State-machine that pulls file paths + content from malformed JSON

### Truncation Detection

- Checks `finish_reason === "length"` from the API stream
- Scans each file's last characters for valid endings (`}`, `;`, `)`, `>`, etc.)
- Truncated files are **dropped** to avoid writing broken code

---

## Runtime Architecture

The app supports two runtime backends, selected by the `RUNTIME` environment variable. Both implement the same interface (defined in `runtime.js`):

```
init(), startProject(), stopProject(), getStatus(), getPort(),
getPreviewUrl(), waitForReady(), checkForCompileErrors(),
getLogs(), installDependencies()
```

| Feature | Docker (`docker.js`) | ACA (`aca-sessions.js`) |
|---------|---------------------|------------------------|
| Container | Local Docker Desktop | Azure Container Apps Session Pool |
| File delivery | Bind mount (instant) | GET `/__api/write/{path}?c={base64url}` |
| Preview access | Direct `http://localhost:{port}` | Proxy through Express (port 3002) |
| Startup | ~5s (local image) | ~30-60s (cold), ~5s (warm pool) |
| Dependencies | Docker Desktop required | Azure subscription + `az login` |
| Isolation | Per-container, local | Per-session, cloud-hosted sandbox |

### ACA File Push — Why GET?

The ACA Dynamic Sessions data plane only forwards **GET** requests to custom containers. POST/PUT/DELETE all return 404. The solution:

1. **`spark-api-plugin.js`** (Vite middleware in the container) exposes:
   - `GET /__api/write/{filePath}?c={base64url-content}` — writes a single file
   - `GET /__api/health` — health probe
2. **`aca-proxy.cjs`** sits in front of Vite (port 5173 → 5174), stripping `identifier` and `api-version` query params that the ACA data plane injects
3. The server only uploads `src/App.jsx` and `src/App.css` (AI-generated files). Template files (`vite.config.js`, `index.html`, `src/main.jsx`, `package.json`) are baked into the container image and must NOT be overwritten

### ACA Preview Proxy

In ACA mode, the Express server runs a second Express app on port 3002 that proxies iframe requests to the ACA session:

```
Browser iframe (localhost:3002)
  → previewApp middleware
  → reads _activePreviewId (set by startProject or /api/projects/:id/activate)
  → fetches {poolDataEndpoint}{path}?identifier={projectId}
  → streams response back to iframe
```

This allows the iframe to load with its own origin (`localhost:3002`), so Vite's absolute paths (`/src/main.jsx`, `/node_modules/.vite/...`) resolve correctly.

---

## Docker Container Management

### Architecture

- **Engine:** `dockerode` (connects to Docker Desktop named pipe on Windows)
- **Base image:** `copilot-spark-base` — `node:20-alpine`, runs `npm install && npx vite --host 0.0.0.0`
- **One container per project:** named `spark-<projectId>`

### Container Lifecycle

| Operation | Details |
|-----------|---------|
| **Init** (server boot) | Lists all `spark-*` containers → stops & removes them. Cleans orphaned `spark-*-modules` volumes. Prevents port conflicts on restart. |
| **Start** | Allocates next available port → creates container with bind mount (`workspace/<id>/` → `/app`) + named volume (`spark-<id>-modules` → `/app/node_modules`) → starts → begins readiness polling |
| **Readiness probe** | Polls `http://localhost:<port>` every 1.5s, up to 60s timeout |
| **Error detection** | Scans container logs for error patterns + fetches Vite response looking for error overlay (`vite-error-overlay`, `SyntaxError`, `Failed to resolve import`, etc.) |
| **Install deps** | Execs `npm install` inside the running container (triggered when new dependencies are added) |
| **Stop** | Stop (3s grace) → force remove → free port |
| **Logs** | Returns last 150 lines of stdout/stderr |

### Volume Strategy

```
Host filesystem                    Docker container
workspace/<id>/src/App.jsx   ──▶   /app/src/App.jsx        (bind mount, live HMR)
                                   /app/node_modules/       (named volume, isolated)
```

- **Bind mount** for source: Vite HMR detects changes written by the server
- **Named volume** for `node_modules`: avoids Windows ↔ Linux platform mismatches

### Port Allocation

- Sequential from `DOCKER_BASE_PORT` (default 4000)
- `usedPorts` Set prevents collisions
- Freed on container stop

---

## ACA Dynamic Sessions

### Architecture

- **Engine:** Azure Container Apps Session Pool (Custom Container type)
- **Base image:** Built from `templates/vite-react/Dockerfile.aca` and pushed to Azure Container Registry
- **One session per project:** identified by `projectId` as the session `identifier`
- **Authentication:** `DefaultAzureCredential` from `@azure/identity` (supports `az login`, managed identity, service principal)

### Container Image

The ACA image (`Dockerfile.aca`) bakes in everything:

```
node:20-alpine
├── /opt/viteapp/
│   ├── package.json + node_modules/  (pre-installed)
│   ├── vite.config.js               (ACA version: port 5174, includes sparkApi plugin)
│   ├── spark-api-plugin.js          (GET /__api/write + health endpoints)
│   ├── aca-proxy.cjs                (strips ?identifier= and ?api-version=)
│   ├── index.html, src/main.jsx     (template files)
│   └── src/App.jsx, src/App.css     (placeholder, overwritten by AI)
```

### Session Lifecycle

| Operation | Details |
|-----------|---------|
| **Init** (server boot) | Resolves pool data endpoint via ARM API, verifies Azure credentials |
| **Start** | Probes pool endpoint to allocate session pod (retries for 502/429 cold-starts) → uploads files via GET `/__api/write/` → runs `npm install` for new deps → sets up preview proxy |
| **File push** | Individual `GET /__api/write/{path}?c={base64url}&identifier={id}` per file; validates response is JSON (not Vite's SPA fallback) |
| **Error detection** | Reads `/tmp/vite.log` via exec, probes preview URL for `vite-error-overlay` |
| **Stop** | DELETE session via data plane API |

### Protected Files

When pushing code to a running session, only AI-generated files are uploaded:

| Uploaded (overwritten each turn) | Protected (baked into image, never overwritten) |
|----------------------------------|-------------------------------------------------|
| `src/App.jsx` | `vite.config.js` (ACA version with spark-api plugin) |
| `src/App.css` | `index.html`, `src/main.jsx`, `package.json` |

This is critical — uploading the local `vite.config.js` (Docker mode, no plugin) would destroy the ACA container's ability to receive file writes.

---

## Auto-Fix Loop

When the generated code has build errors, the system automatically attempts to fix them.

```
Code Written → Vite Starts → Error Detected?
                                  │
                              yes │         no
                                  ▼          ▼
                          ┌─────────────┐   Done ✓
                          │ Auto-Fix    │
                          │ Attempt 1/3 │
                          └──────┬──────┘
                                 │
                    ┌────────────┼────────────┐
                    │ Missing    │ Other      │
                    │ imports    │ errors     │
                    ▼            ▼            │
              "Consolidate    Send error     │
               into single    log to model"  │
               App.jsx"                      │
                    │            │            │
                    └────────────┘            │
                          │                  │
                    Write fixed files        │
                    Wait 3s + probe          │
                          │                  │
                    Still broken? ──no──────▶│
                          │ yes              │
                    attempt < 3? ──no───▶ Give up
                          │ yes
                    Retry with fresh logs
```

### Error Classification

- **Missing imports** (`Failed to resolve import "..."`) → instructs model to consolidate into single file
- **Syntax/compile errors** → sends first 1500 chars of error log
- **Only sends last user message + error** (not full history) to conserve tokens

---

## Token & Context Management

### Budget

| | GitHub Models API |
|---|---|
| Max file context | 8,000 chars |
| Max total input | 28,000 chars |
| Max output tokens | 8,192 |

### Message Assembly Order

```
1. System prompt (~1,200 chars, always included)
2. File snapshot (sorted smallest-first, capped by budget)
3. Conversation history (trimmed):
   ├── First message (original app description) — always kept
   ├── [N earlier messages omitted] — if middle messages dropped
   └── Most recent messages — as many as fit in remaining budget
```

### Conversation Trimming (`_trimConversation`)

- Always keeps the **first user message** (the original app description)
- Walks **backwards** from the most recent message, accumulating until budget exhausted
- Inserts a note for skipped messages: `[N earlier messages omitted for brevity]`
- If even the first message exceeds budget, it's truncated

---

## API Reference

### Auth (`/api/auth`)

| Method | Endpoint | Body | Response |
|--------|----------|------|----------|
| `GET` | `/api/auth/status` | — | `{ status, message, runtime }` |
| `GET` | `/api/auth/models` | — | `{ models: [{ id, name, provider }], defaultModel }` |

**Status values:** `authenticated`, `no-token`

### Projects (`/api/projects`)

| Method | Endpoint | Body | Response |
|--------|----------|------|----------|
| `GET` | `/api/projects` | — | `[{ id, name, status, port, createdAt }]` |
| `POST` | `/api/projects` | `{ name, description? }` | Project object |
| `GET` | `/api/projects/:id` | — | Project object + container status |
| `DELETE` | `/api/projects/:id` | — | `{ ok: true }` |
| `POST` | `/api/projects/:id/start` | — | `{ previewUrl, ready }` |
| `POST` | `/api/projects/:id/stop` | — | `{ ok: true }` |
| `POST` | `/api/projects/:id/activate` | — | `{ previewUrl, active }` |
| `GET` | `/api/projects/:id/logs` | — | `{ logs }` |
| `GET` | `/api/projects/:id/files` | — | `{ "src/App.jsx": "content", ... }` |

The `activate` endpoint switches the ACA preview proxy to the selected project's session without restarting it. It's called by the client when clicking a project in the sidebar.

### Chat (`/api/chat`) — SSE

| Method | Endpoint | Body | Response |
|--------|----------|------|----------|
| `POST` | `/api/chat/:projectId` | `{ message, model? }` | SSE stream |

**SSE Event Types:**

| Event | Data | Description |
|-------|------|-------------|
| `status` | `{ type, message, previewUrl? }` | Progress: generating, writing, building, ready, error |
| `chunk` | `{ content }` | Raw streaming tokens from the model |
| `message` | `{ content }` | Assistant's human-readable explanation |
| `files` | `{ files: string[] }` | List of files written to disk |
| `error` | `{ message }` | Error description |
| `done` | `{}` | Stream complete |

### Health

| Method | Endpoint | Response |
|--------|----------|----------|
| `GET` | `/api/health` | `{ status: 'ok', timestamp }` |

---

## Client Architecture

### Component Tree

```
<App>
  └── <AuthGate>                    # Checks token config, shows setup or renders app
       └── <AppContent>
            ├── <Sidebar>           # Project list + new/delete
            └── main-content
                 ├── project-header
                 │    ├── name + status badge
                 │    ├── runtime badge (☁ ACA Sessions / 🐳 Docker)
                 │    ├── auth badge (✦ GitHub Models)
                 │    ├── model selector (<select> from /api/auth/models)
                 │    └── view toggle (Preview ↔ Code)
                 └── workspace-area
                      ├── <ChatPanel>        # Messages + input
                      │    ├── suggestions   # Quick-start chips (todo, weather, timer)
                      │    ├── <MessageBubble> × N
                      │    └── textarea + send button
                      └── <PreviewPanel>     # Iframe + toolbar (when view=preview)
                           ├── toolbar (url, refresh, open-in-tab)
                           └── <iframe src={previewUrl} key={refreshKey} />
                      └── <FilesPanel>       # Source viewer (when view=code)
                           ├── file list
                           └── syntax-highlighted content
```

### State Management

All state lives in `AppContent` via `useState`:
- `projects` — list of all projects
- `activeId` — currently selected project
- `messages` — `{ [projectId]: Message[] }` — conversation per project
- `previewUrl` — current iframe URL
- `previewRefresh` — counter incremented on `ready` status to force iframe reload
- `generating` — loading flag
- `status` — current status text
- `showFiles` — toggles between Preview and Code panels
- `selectedModel` — currently selected AI model
- `availableModels` — models from `/api/auth/models`
- `runtime` — `'docker'` or `'aca'` (from auth status)

### Preview Refresh Strategy

The iframe's `sandbox` attribute blocks Vite's HMR WebSocket. Instead:
1. Server sends `{ type: 'ready', previewUrl }` SSE event after changes
2. Client increments `previewRefresh` counter
3. `PreviewPanel` watches this via `useEffect` → increments internal `refreshKey`
4. `<iframe key={refreshKey}>` remounts, forcing a full page reload

---

## Configuration

All settings via `.env` (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `GITHUB_TOKEN` | — | GitHub PAT for Models API (or OpenAI key for alternative backends) |
| `COPILOT_API_ENDPOINT` | `https://models.inference.ai.azure.com/chat/completions` | Any OpenAI-compatible endpoint |
| `COPILOT_MODEL` | `gpt-4o` | Model name |
| `PORT` | `3001` | Express server port |
| `WORKSPACE_DIR` | `./workspace` | Generated project storage |
| `RUNTIME` | `docker` | Runtime backend: `docker` or `aca` |
| `DOCKER_BASE_PORT` | `4000` | First container port (Docker mode) |
| `DOCKER_IMAGE` | `copilot-spark-base` | Docker image tag (Docker mode) |
| `ACA_POOL_ENDPOINT` | — | ARM resource path for ACA Session Pool (ACA mode) |
| `PREVIEW_PORT` | `3002` | Port for ACA preview proxy (ACA mode) |

### Using alternative backends

See [Authentication](#authentication) for examples of swapping in OpenAI, Azure OpenAI, or Ollama.

---

## Running the Project

### Prerequisites

- Node.js 20+, npm 10+
- **Docker mode:** Docker Desktop (running)
- **ACA mode:** Azure subscription, Azure CLI (`az login`), `@azure/identity` package
- GitHub account with a Personal Access Token

### Setup — Docker Mode

```bash
npm run setup          # Install all deps + build Docker base image
copy .env.example .env # Create config — add your GITHUB_TOKEN
npm run dev            # Start server + client
```

### Setup — ACA Mode

```bash
npm run setup:aca           # Install deps + @azure/identity (no Docker build)
.\infra\deploy.ps1          # Provision Azure resources (or ./infra/deploy.sh on Linux)
# Copy ACA_POOL_ENDPOINT from script output into .env
# Set RUNTIME=aca in .env
az login
npm run dev
```

Open `http://localhost:5174`

### npm Scripts

| Script | Description |
|--------|-------------|
| `npm run setup` | Full setup: install root + server + client deps, build Docker image |
| `npm run setup:aca` | ACA setup: install deps + `@azure/identity` (no Docker needed) |
| `npm run dev` | Start server + client concurrently |
| `npm run dev:server` | Server only (with `--watch`) |
| `npm run dev:client` | Client only |
| `npm run docker:build-base` | Rebuild Docker base image |
| `npm run deploy:aca` | Run `infra/deploy.ps1` |
| `npm run teardown:aca` | Run `infra/teardown.ps1` |

### Project Persistence

- Projects are saved as folders in `workspace/` with a `.spark.json` metadata file
- On server restart, all existing projects are restored from the workspace directory
- Conversation history is persisted in `.spark.json`
- Docker containers are cleaned up on restart (rebuilt on next use)
