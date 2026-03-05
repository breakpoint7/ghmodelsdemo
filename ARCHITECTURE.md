# Copilot Spark — Architecture Reference

> **Last updated:** March 2026 · A GitHub Models API–powered app builder that generates complete React + Vite applications inside Docker containers from natural language descriptions.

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

**Core loop:**
1. User describes an app in natural language
2. Server sends the description + existing file context to the GitHub Models API
3. The model returns structured JSON with complete file contents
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
│       │   ├── AuthGate.jsx        # Token-check gate / setup instructions
│       │   ├── ChatPanel.jsx       # Messages + input + suggestion chips
│       │   ├── MessageBubble.jsx   # User/assistant/error message rendering
│       │   ├── PreviewPanel.jsx    # Iframe preview + toolbar (refresh, open in tab)
│       │   └── Sidebar.jsx         # Project list with status indicators
│       └── services/
│           ├── api.js              # REST + SSE: projects CRUD, chat streaming
│           └── auth.js             # Auth status check
│
├── server/                         # Express API (port 3001)
│   ├── package.json                # express, cors, dockerode, dotenv, uuid
│   ├── config.js                   # Loads .env → config object
│   ├── index.js                    # Boot: restore projects → clean Docker → listen
│   ├── routes/
│   │   ├── auth.js                 # /api/auth/* — token status check
│   │   ├── chat.js                 # /api/chat/:id — SSE-streamed generation + auto-fix
│   │   └── projects.js             # /api/projects/* — CRUD, start/stop, logs, files
│   └── services/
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
   └─▶ POST /api/chat/:projectId  { message: "Build a todo app" }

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
| `GET` | `/api/auth/status` | — | `{ status, message }` |

**Status values:** `authenticated`, `no-token`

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
  └── <AuthGate>                    # Checks token config, shows setup or renders app
       ├── auth-bar (fixed top-right: badge)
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
| `GITHUB_TOKEN` | — | GitHub PAT for Models API (or OpenAI key for alternative backends) |
| `COPILOT_API_ENDPOINT` | `https://models.inference.ai.azure.com/chat/completions` | Any OpenAI-compatible endpoint |
| `COPILOT_MODEL` | `gpt-4o` | Model name |
| `PORT` | `3001` | Express server port |
| `WORKSPACE_DIR` | `./workspace` | Generated project storage |
| `DOCKER_BASE_PORT` | `4000` | First container port |
| `DOCKER_IMAGE` | `copilot-spark-base` | Docker image tag |

### Using alternative backends

See [Authentication](#authentication) for examples of swapping in OpenAI, Azure OpenAI, or Ollama.

---

## Running the Project

### Prerequisites

- Node.js 20+, npm 10+
- Docker Desktop (running)
- GitHub account with a Personal Access Token

### Setup

```bash
npm run setup          # Install all deps + build Docker base image
copy .env.example .env # Create config — add your GITHUB_TOKEN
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
