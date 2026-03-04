# ✦ Copilot Spark

A **GitHub Copilot–powered app builder**. Describe the app you want and watch
Copilot generate a complete React + Vite application inside a Docker container,
with a live preview — all from your browser.

> Think of it as your own mini GitHub Spark.

---

## Prerequisites

| Tool | Version | Notes |
|------|---------|-------|
| **Node.js** | 20 + | `node -v` |
| **npm** | 10 + | ships with Node |
| **Docker** | Desktop or Engine | must be running |
| **GitHub PAT** | classic or fine-grained | needs **Copilot** (or **Models**) scope |

---

## Quick Start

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

---

## How It Works

```
┌────────────┐   describe app    ┌─────────────┐   generate code   ┌──────────────────┐
│  Browser   │ ───────────────▶  │  Express API │ ────────────────▶ │ GitHub Copilot   │
│ React/Vite │                   │  (port 3001) │                   │ (Models API)     │
└─────┬──────┘                   └──────┬───────┘                   └──────────────────┘
      │  iframe preview                 │  write files
      │                                 ▼
      │                          ┌──────────────┐
      └─────────────────────────▶│ Docker       │  Vite dev server
                                 │ Container    │  (port 4000+)
                                 └──────────────┘
```

1. You describe what you want (e.g. *"Build a todo app with dark theme"*).
2. The server sends your description + any existing file context to the
   **GitHub Copilot Chat API** (via the GitHub Models endpoint).
3. Copilot returns a structured JSON response with complete file contents.
4. The server writes those files into a workspace directory and spins up a
   Docker container running `vite --host 0.0.0.0`.
5. The browser shows a **live preview** via an iframe pointing at the
   container's port.
6. You can keep chatting to iterate — files are updated in place and Vite's
   HMR reloads the preview automatically.
7. If the build has errors, the server **auto-feeds them back to Copilot**
   for up to 3 fix attempts.

---

## Project Structure

```
copilot-spark/
├── client/               React UI (Vite, port 5174)
│   └── src/
│       ├── App.jsx       Main layout — sidebar, chat, preview
│       ├── components/   ChatPanel, PreviewPanel, Sidebar, MessageBubble
│       └── services/     API + SSE client
├── server/               Express API (port 3001)
│   ├── index.js          Entry point
│   ├── config.js         Env / defaults
│   ├── routes/
│   │   ├── chat.js       POST /api/chat/:id  (SSE stream)
│   │   └── projects.js   CRUD + Docker lifecycle
│   └── services/
│       ├── copilot.js    GitHub Models / Copilot integration
│       ├── docker.js     Container management via dockerode
│       └── project.js    File I/O + conversation state
├── templates/
│   └── vite-react/       Scaffold copied into each new project
│       └── Dockerfile    Base image for generated apps
└── workspace/            Generated projects live here (git-ignored)
```

---

## Configuration

All settings live in `.env` (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `GITHUB_TOKEN` | — | GitHub PAT with Copilot / Models access |
| `COPILOT_API_ENDPOINT` | `https://models.inference.ai.azure.com/chat/completions` | Chat-completions endpoint |
| `COPILOT_MODEL` | `gpt-4o` | Model name |
| `PORT` | `3001` | Express server port |
| `WORKSPACE_DIR` | `./workspace` | Where generated projects are stored |
| `DOCKER_BASE_PORT` | `4000` | First port allocated to containers |
| `DOCKER_IMAGE` | `copilot-spark-base` | Docker image tag for the app runner |

### Using a different model

You can point `COPILOT_API_ENDPOINT` at any OpenAI-compatible chat completions
API (Azure OpenAI, Ollama, etc.) and set `COPILOT_MODEL` accordingly.

---

## Scripts

| Command | What it does |
|---------|-------------|
| `npm run setup` | Install all deps + build Docker base image |
| `npm run dev` | Start server + client concurrently |
| `npm run dev:server` | Server only |
| `npm run dev:client` | Client only |
| `npm run docker:build-base` | Rebuild the Docker base image |

---

## FAQ

**Q: The preview shows nothing / keeps loading.**
Check that Docker Desktop is running and the base image was built:
```bash
docker images | grep copilot-spark-base
```
If missing, run `npm run docker:build-base`.

**Q: I get a 401 from the Copilot API.**
Make sure `GITHUB_TOKEN` in `.env` is a valid PAT. For the GitHub Models
endpoint you need a token with the `models:read` scope (or a classic PAT).

**Q: Can I use my own OpenAI key?**
Yes — set `COPILOT_API_ENDPOINT=https://api.openai.com/v1/chat/completions`
and `GITHUB_TOKEN=sk-…`.

---

## License

MIT
