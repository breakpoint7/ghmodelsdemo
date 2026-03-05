Copilot Spark — Complete
27 files across 4 areas, all passing build checks:

Architecture
Client (App.jsx) — React + Vite UI on port 5174 with a dark-themed split layout: sidebar for projects, chat panel on the left, live preview iframe on the right
Server (index.js) — Express API on port 3001 handling project CRUD, SSE-streamed chat, and Docker orchestration
Copilot Integration (copilot.js) — Calls the GitHub Copilot Chat API (via GitHub Models endpoint) with a system prompt that instructs the model to return structured JSON with complete file contents
Docker Runtime (docker.js) — Spins up isolated containers per project using volume mounts so Vite HMR works live
Auto-fix loop (chat.js) — If the generated code has build errors, automatically feeds them back to Copilot for up to 3 fix attempts

How to run
# 1. Copy .env.example → .env, add your GITHUB_TOKEN
copy .env.example .env

# 2. Start everything
npm run dev

Open http://localhost:5174, create a project, describe what you want, and the system will:

Stream the Copilot response
Write generated files to workspace/<id>/
Start a Docker container with Vite dev server
Show the live preview in the iframe
Allow iterative changes through continued chat