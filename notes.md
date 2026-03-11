Copilot Spark — Complete
Files across 5 areas, all passing build checks:

Architecture
- Client (App.jsx) — React + Vite UI on port 5174 with a dark-themed split layout: sidebar for projects, chat panel on the left, preview/code toggle on the right, model selector in the header
- Server (index.js) — Express API on port 3001 handling project CRUD, SSE-streamed chat, and runtime orchestration. In ACA mode, also runs a preview proxy on port 3002
- Copilot Integration (copilot.js) — Calls the GitHub Models API with a system prompt that instructs the model to return structured JSON with complete file contents
- Runtime Abstraction (runtime.js) — Selects Docker or ACA Dynamic Sessions based on the RUNTIME env var
- Docker Runtime (docker.js) — Spins up isolated containers per project using volume mounts so Vite HMR works live
- ACA Runtime (aca-sessions.js) — Manages Azure Container Apps Dynamic Sessions; pushes files via GET-based API (/__api/write/) since the ACA data plane only forwards GET requests
- Auto-fix loop (chat.js) — If the generated code has build errors, automatically feeds them back to the model for up to 3 fix attempts

How to run (Docker mode)
# 1. Copy .env.example → .env, add your GITHUB_TOKEN
copy .env.example .env

# 2. Start everything (installs deps + builds Docker image)
npm run setup
npm run dev

How to run (ACA mode)
# 1. Copy .env.example → .env, add GITHUB_TOKEN, set RUNTIME=aca
copy .env.example .env

# 2. Deploy Azure resources
.\infra\deploy.ps1
# Copy ACA_POOL_ENDPOINT from output into .env

# 3. Install deps + Azure identity lib
npm run setup:aca

# 4. Start
az login
npm run dev

Open http://localhost:5174, create a project, describe what you want, and the system will:

- Stream the model response
- Write generated files to workspace/<id>/
- Start a Docker container or ACA session with Vite dev server
- Show the live preview in the iframe (direct port for Docker, proxy on :3002 for ACA)
- Allow iterative changes through continued chat
- Switch between projects via sidebar (preview proxy switches automatically in ACA mode)