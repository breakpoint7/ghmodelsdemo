# Copilot Spark — Architecture Reference

> **Last updated:** March 2026 · A GitHub Copilot–powered app builder that generates complete React + Vite applications inside Docker containers from natural language descriptions.

---

## Table of Contents

- [Overview](#overview)
- [Project Structure](#project-structure)
- [Authentication](#authentication)
- [Code Generation Flow](#code-generation-flow)
- [Docker Container Management](#docker-container-management)
- [Auto-Fix Loop](#auto-fix-loop)
- [Token & Context Management](#token--context-management)
- [API Reference](#api-reference)
- [Client Architecture](#client-architecture)
- [Configuration](#configuration)
- [Running the Project](#running-the-project)

---

## Overview

```
┌─────────────┐   describe app   ┌──────────────┐  generate code  ┌───────────────────┐
│   Browser    │ ──────────────▶  │  Express API  │ ─────────────▶ │ GitHub Copilot API │
│  React/Vite  │   (SSE stream)  │  (port 3001)  │  (or fallback) │ (premium) / Models │
│  port 5174   │                  └──────┬───────┘                 └───────────────────┘
└──────┬───────┘                         │
       │ iframe preview                  │ write files + manage container
       │                                 ▼
       │                          ┌──────────────┐
       └─────────────────────────▶│   Docker      │  Vite dev server
                                  │  Container    │  (port 4000+)
                                  └──────────────┘
```

**Core loop:**
1. User describes an app in natural language
2. Server sends the description + existing file context to the GitHub Copilot API
3. Copilot returns structured JSON with complete file contents
4. Server writes files to disk and starts/updates a Docker container running Vite
5. Browser shows a live preview via iframe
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
│       │   ├── AuthGate.jsx        # OAuth device-flow gate / fallback pass-through
│       │   ├── ChatPanel.jsx       # Messages + input + suggestion chips
│       │   ├── MessageBubble.jsx   # User/assistant/error message rendering
│       │   ├── PreviewPanel.jsx    # Iframe preview + toolbar (refresh, open in tab)
│       │   └── Sidebar.jsx         # Project list with status indicators
│       └── services/
│           ├── api.js              # REST + SSE: projects CRUD, chat streaming
│           └── auth.js             # OAuth helpers: login, status polling, logout
│
├── server/                         # Express API (port 3001)
│   ├── package.json                # express, cors, dockerode, dotenv, uuid
│   ├── config.js                   # Loads .env → config object
│   ├── index.js                    # Boot: restore projects → clean Docker → listen
│   ├── routes/
│   │   ├── auth.js                 # /api/auth/* — device flow, status, logout
│   │   ├── chat.js                 # /api/chat/:id — SSE-streamed generation + auto-fix
│   │   └── projects.js             # /api/projects/* — CRUD, start/stop, logs, files
│   └── services/
│       ├── copilot-auth.js         # OAuth device flow → Copilot JWT exchange + refresh
│       ├── copilot.js              # LLM: system prompt, streaming, JSON parsing, fix loop
│       ├── docker.js               # Container lifecycle, port management, error detection
│       └── project.js              # Filesystem CRUD, conversation persistence (.spark.json)
│
├── templates/
│   └── vite-react/                 # Scaffold copied into each new project
│       ├── Dockerfile              # node:20-alpine → npm install + vite --host
│       ├── package.json            # Minimal: react, react-dom, vite
│       ├── vite.config.js          # host 0.0.0.0, port 5173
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

Two modes with automatic fallback:

### Mode 1: GitHub Copilot OAuth (Premium) ⭐

Uses the same device flow as VS Code to get a Copilot-scoped JWT.

```
Client                    Server                     GitHub
  │ POST /api/auth/login    │                           │
  │ ──────────────────────▶ │ POST /login/device/code   │
  │                         │ ─────────────────────────▶│
  │ { userCode, uri }       │ { device_code, user_code }│
  │ ◀────────────────────── │ ◀─────────────────────────│
  │                         │                           │
  │ User enters code at github.com/login/device         │
  │                         │                           │
  │                         │ Poll /login/oauth/access_token (every 5s)
  │                         │ ─────────────────────────▶│
  │                         │ { access_token }          │
  │                         │ ◀─────────────────────────│
  │                         │                           │
  │                         │ GET /copilot_internal/v2/token
  │                         │ ─────────────────────────▶│
  │                         │ { token, expires_at }     │
  │                         │ ◀─────────────────────────│
  │                         │                           │
  │ Poll GET /api/auth/status                           │
  │ { status: 'signed-in', user: { login, avatar } }   │
```

- **Client ID:** `Iv1.b507a08c87ecfe98` (Copilot's well-known OAuth app)
- **Copilot JWT** is short-lived; auto-refreshed when within 5 minutes of expiry
- **API calls** go to `https://api.githubcopilot.com/chat/completions` with headers:
  - `Editor-Version: vscode/1.96.0`
  - `Editor-Plugin-Version: copilot-chat/0.24.0`
  - `Copilot-Integration-Id: vscode-chat`
  - `Openai-Intent: conversation-panel`

### Mode 2: GitHub Models / Manual Token (Fallback)

- If `GITHUB_TOKEN` is set in `.env` but no OAuth login occurred
- Auth status returns `"fallback"` → app loads with a yellow "⚡ Upgrade to Copilot" badge
- API calls go to the configured `COPILOT_API_ENDPOINT` with Bearer token auth
- Works with any OpenAI-compatible endpoint (Azure OpenAI, Ollama, OpenAI direct)

### Mode 3: No Token

- Shows a full-screen sign-in page requiring GitHub OAuth

---

## Code Generation Flow

### End-to-end sequence for a user message:

```
1. User types message in ChatPanel
   └─▶ POST /api/chat/:projectId  { message: "Build a todo app" }

2. Server records message in conversation + reads current files from disk

3. Server calls copilotService.generateStream()
   ├─ _getApiConfig()  →  Copilot premium or Models fallback
   ├─ _buildMessages()  →  [system prompt, file snapshot, trimmed conversation]
   └─ fetch(endpoint, { stream: true })

4. SSE events stream back to client:
   ├─ event: status   →  "Asking Copilot to generate your app…"
   ├─ event: chunk    →  raw JSON tokens (not displayed)
   ├─ event: message  →  assistant's human-readable explanation
   ├─ event: status   →  "Writing 2 file(s)…"
   ├─ event: files    →  { files: ["src/App.jsx", "src/App.css"] }
   ├─ event: status   →  "Starting development server in Docker…"
   ├─ event: status   →  "Installing dependencies & starting Vite…"
   ├─ event: status   →  { type: 'ready', previewUrl: 'http://localhost:4000' }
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

### Budget by API Mode

| | Copilot (Premium) | GitHub Models (Fallback) |
|---|---|---|
| Max file context | 40,000 chars | 8,000 chars |
| Max total input | 100,000 chars | 28,000 chars |
| Max output tokens | 16,384 | 8,192 |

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
| `GET` | `/api/auth/status` | — | `{ status, user?, error?, fallback? }` |
| `POST` | `/api/auth/login` | — | `{ userCode, verificationUri, expiresIn }` |
| `POST` | `/api/auth/logout` | — | `{ ok: true }` |

**Status values:** `signed-out`, `pending`, `signed-in`, `fallback`, `error`

### Projects (`/api/projects`)

| Method | Endpoint | Body | Response |
|--------|----------|------|----------|
| `GET` | `/api/projects` | — | `[{ id, name, status, port, createdAt }]` |
| `POST` | `/api/projects` | `{ name, description? }` | Project object |
| `GET` | `/api/projects/:id` | — | Project object + container status |
| `DELETE` | `/api/projects/:id` | — | `{ ok: true }` |
| `POST` | `/api/projects/:id/start` | — | `{ port, previewUrl }` |
| `POST` | `/api/projects/:id/stop` | — | `{ ok: true }` |
| `GET` | `/api/projects/:id/logs` | — | `{ logs }` |
| `GET` | `/api/projects/:id/files` | — | `{ "src/App.jsx": "content", ... }` |

### Chat (`/api/chat`) — SSE

| Method | Endpoint | Body | Response |
|--------|----------|------|----------|
| `POST` | `/api/chat/:projectId` | `{ message }` | SSE stream |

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
  └── <AuthGate>                    # Checks auth, shows login or renders app
       ├── auth-bar (fixed top-right: badge + user + logout)
       └── <AppContent>
            ├── <Sidebar>           # Project list + new/delete
            └── main-content
                 ├── project-header (name + status badge)
                 └── workspace-area
                      ├── <ChatPanel>        # Messages + input
                      │    ├── suggestions   # Quick-start chips (todo, weather, timer)
                      │    ├── <MessageBubble> × N
                      │    └── textarea + send button
                      └── <PreviewPanel>     # Iframe + toolbar
                           ├── toolbar (url, refresh, open-in-tab)
                           └── <iframe src={previewUrl} key={refreshKey} />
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
| `GITHUB_TOKEN` | — | GitHub PAT for Models fallback / OpenAI key |
| `COPILOT_API_ENDPOINT` | `https://models.inference.ai.azure.com/chat/completions` | Any OpenAI-compatible endpoint |
| `COPILOT_MODEL` | `gpt-4o` | Model name |
| `PORT` | `3001` | Express server port |
| `WORKSPACE_DIR` | `./workspace` | Generated project storage |
| `DOCKER_BASE_PORT` | `4000` | First container port |
| `DOCKER_IMAGE` | `copilot-spark-base` | Docker image tag |

### Using alternative backends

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

## Running the Project

### Prerequisites

- Node.js 20+, npm 10+
- Docker Desktop (running)
- GitHub account with Copilot access (for premium mode)

### Setup

```bash
npm run setup          # Install all deps + build Docker base image
copy .env.example .env # Create config (add GITHUB_TOKEN if not using OAuth)
npm run dev            # Start server + client
```

Open `http://localhost:5174`

### npm Scripts

| Script | Description |
|--------|-------------|
| `npm run setup` | Full setup: install root + server + client deps, build Docker image |
| `npm run dev` | Start server + client concurrently |
| `npm run dev:server` | Server only (with `--watch`) |
| `npm run dev:client` | Client only |
| `npm run docker:build-base` | Rebuild Docker base image |

### Project Persistence

- Projects are saved as folders in `workspace/` with a `.spark.json` metadata file
- On server restart, all existing projects are restored from the workspace directory
- Conversation history is persisted in `.spark.json`
- Docker containers are cleaned up on restart (rebuilt on next use)
