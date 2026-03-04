FROM node:20-alpine

WORKDIR /app

# The host project is volume-mounted at /app.
# node_modules lives in a separate Docker volume to avoid platform mismatches.
# On start: install deps, then launch the Vite dev server.
CMD ["sh", "-c", "npm install --prefer-offline 2>&1 && npx vite --host 0.0.0.0 --port 5173 2>&1"]
