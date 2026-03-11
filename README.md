# ✦ Copilot Spark

A **GitHub Copilot–powered app builder**. Describe the app you want and watch
Copilot generate a complete React + Vite application, with a live preview — all
from your browser.

Supports two runtime backends:
- **Docker** — local Docker containers with bind-mounted source (instant HMR)
- **ACA Dynamic Sessions** — cloud-hosted sandboxes on Azure Container Apps (no Docker required)

> Think of it as your own mini GitHub Spark.

---

## Prerequisites

| Tool | Version | Notes |
|------|---------|-------|
| **Node.js** | 20 + | `node -v` |
| **npm** | 10 + | ships with Node |
| **GitHub PAT** | classic or fine-grained | needs **Models** scope |

Plus **one** of:

| Runtime | Requirement |
|---------|-------------|
| **Docker mode** | Docker Desktop running |
| **ACA mode** | Azure subscription + Azure CLI (`az login`) |

---

## Quick Start (Docker Mode)

```bash
# 1 — Clone & install everything (server + client + Docker base image)
npm run setup

# 2 — Create your .env from the example
cp .env.example .env          # Linux / macOS
copy .env.example .env         # Windows CMD

# 3 — Paste your GitHub token into .env
#     GITHUB_TOKEN=ghp_…

# 4 — Start both dev servers
npm run dev
```

Then open **http://localhost:5174**.

## Quick Start (ACA Mode)

```bash
# 1 — Install deps (no Docker needed)
npm run setup:aca

# 2 — Deploy Azure resources
.\infra\deploy.ps1             # PowerShell
# or: ./infra/deploy.sh        # Bash

# 3 — Copy the ACA_POOL_ENDPOINT from the script output into .env
#     Set RUNTIME=aca

# 4 — Start
az login
npm run dev
```

Then open **http://localhost:5174**.
You may need to refresh the browser if you see an auth error on start.

See [infra/README.md](infra/README.md) for detailed ACA deployment instructions.

---

## How It Works

### Docker Mode

```
┌────────────┐   describe app    ┌─────────────┐   generate code   ┌──────────────────┐
│  Browser   │ ───────────────▶  │  Express API │ ────────────────▶ │ GitHub Models    │
│ React/Vite │                   │  (port 3001) │                   │ API (OpenAI)     │
└─────┬──────┘                   └──────┬───────┘                   └──────────────────┘
      │  iframe preview                 │  write files (bind mount)
      │                                 ▼
      │                          ┌──────────────┐
      └─────────────────────────▶│ Docker       │  Vite dev server
                                 │ Container    │  (port 4000+)
                                 └──────────────┘
```

### ACA Mode

```
┌────────────┐   describe app    ┌─────────────┐   generate code   ┌──────────────────┐
│  Browser   │ ───────────────▶  │  Express API │ ────────────────▶ │ GitHub Models    │
│ React/Vite │                   │  (port 3001) │                   │ API (OpenAI)     │
└─────┬──────┘                   └──────┬───────┘                   └──────────────────┘
      │  iframe                         │  GET /__api/write/ (push files)
      │                                 ▼
      │   ┌──────────────┐       ┌───────────────────┐
      └──▶│ Preview Proxy │─────▶│ ACA Session Pool  │
          │ (port 3002)  │      │ (Azure cloud)     │
          └──────────────┘      └───────────────────┘
```

1. You describe what you want (e.g. *"Build a todo app with dark theme"*).
2. The server sends your description + any existing file context to the
   **GitHub Models API** (OpenAI-compatible endpoint).
3. The model returns a structured JSON response with complete file contents.
4. The server writes those files and either:
   - **Docker:** writes to a bind-mounted workspace → Vite HMR auto-reloads
   - **ACA:** pushes `src/App.jsx` and `src/App.css` via GET requests to the session
5. The browser shows a **live preview** via an iframe.
6. You can keep chatting to iterate — files are updated and the preview refreshes.
7. If the build has errors, the server **auto-feeds them back to the model**
   for up to 3 fix attempts.

---

## Project Structure

```
copilot-spark/
├── client/               React UI (Vite, port 5174)
│   └── src/
│       ├── App.jsx       Main layout — sidebar, chat, preview/code toggle
│       ├── components/   ChatPanel, PreviewPanel, FilesPanel, Sidebar, MessageBubble
│       └── services/     API + SSE client, auth
├── server/               Express API (port 3001)
│   ├── index.js          Entry point + ACA preview proxy (port 3002)
│   ├── config.js         Env / defaults
│   ├── routes/
│   │   ├── auth.js       GET /api/auth/status + /api/auth/models
│   │   ├── chat.js       POST /api/chat/:id  (SSE stream)
│   │   └── projects.js   CRUD + runtime lifecycle + activate
│   └── services/
│       ├── copilot.js    GitHub Models / LLM integration
│       ├── docker.js     Docker container management via dockerode
│       ├── aca-sessions.js  ACA Dynamic Sessions management
│       ├── runtime.js    Runtime abstraction (selects Docker or ACA)
│       └── project.js    File I/O + conversation state
├── infra/                Azure deployment scripts
│   ├── deploy.ps1/.sh    Provision ACR + ACA + Session Pool
│   └── teardown.ps1/.sh  Delete resource group
├── templates/
│   └── vite-react/       Scaffold copied into each new project
│       ├── Dockerfile        Docker mode image
│       ├── Dockerfile.aca    ACA mode image (baked deps + API plugin)
│       ├── spark-api-plugin.js  Vite middleware for file writes
│       └── aca-proxy.cjs    Strips ACA query params before Vite
└── workspace/            Generated projects live here (git-ignored)
```

---

## Configuration

All settings live in `.env` (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `GITHUB_TOKEN` | — | GitHub PAT with Models access |
| `COPILOT_API_ENDPOINT` | `https://models.inference.ai.azure.com/chat/completions` | Chat-completions endpoint |
| `COPILOT_MODEL` | `gpt-4o` | Model name |
| `PORT` | `3001` | Express server port |
| `WORKSPACE_DIR` | `./workspace` | Where generated projects are stored |
| `RUNTIME` | `docker` | `docker` or `aca` |
| `DOCKER_BASE_PORT` | `4000` | First port allocated to containers (Docker mode) |
| `DOCKER_IMAGE` | `copilot-spark-base` | Docker image tag (Docker mode) |
| `ACA_POOL_ENDPOINT` | — | ARM resource path for Session Pool (ACA mode) |
| `PREVIEW_PORT` | `3002` | ACA preview proxy port (ACA mode) |

### Using a different model

You can point `COPILOT_API_ENDPOINT` at any OpenAI-compatible chat completions
API (Azure OpenAI, Ollama, etc.) and set `COPILOT_MODEL` accordingly.

---

## Scripts

| Command | What it does |
|---------|-------------|
| `npm run setup` | Install all deps + build Docker base image |
| `npm run setup:aca` | Install deps + `@azure/identity` (no Docker needed) |
| `npm run dev` | Start server + client concurrently |
| `npm run dev:server` | Server only |
| `npm run dev:client` | Client only |
| `npm run docker:build-base` | Rebuild the Docker base image |
| `npm run deploy:aca` | Run `infra/deploy.ps1` to provision Azure resources |
| `npm run teardown:aca` | Run `infra/teardown.ps1` to delete Azure resources |

---

## FAQ

**Q: The preview shows nothing / keeps loading.**
- **Docker mode:** Check that Docker Desktop is running and the base image was built:
  ```bash
  docker images | grep copilot-spark-base
  ```
  If missing, run `npm run docker:build-base`.
- **ACA mode:** Check that `ACA_POOL_ENDPOINT` is set in `.env`, you're logged in with `az login`, and the session pool is in `Succeeded` state.

**Q: Code changes don't show up in the preview (ACA mode).**
The container image may be outdated. Rebuild and redeploy:
```bash
.\infra\deploy.ps1   # rebuilds image + updates session pool
```
Then create a new project (existing sessions use the old image).

**Q: I get a 401 from the Models API.**
Make sure `GITHUB_TOKEN` in `.env` is a valid PAT.

**Q: Can I use my own OpenAI key?**
Yes — set `COPILOT_API_ENDPOINT=https://api.openai.com/v1/chat/completions`
and `GITHUB_TOKEN=sk-…`.

**Q: How do I switch between Docker and ACA mode?**
Set `RUNTIME=docker` or `RUNTIME=aca` in `.env` and restart the server.

---

## License

MIT
