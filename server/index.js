import express from 'express';
import cors from 'cors';
import config from './config.js';
import { chatRouter } from './routes/chat.js';
import { projectsRouter } from './routes/projects.js';
import { authRouter } from './routes/auth.js';
import { projectService } from './services/project.js';
import { getRuntimeService } from './services/runtime.js';

const app = express();

// Middleware
app.use(cors({ origin: ['http://localhost:5174', 'http://127.0.0.1:5174', 'http://localhost:3002'] }));
app.use(express.json({ limit: '10mb' }));

// Routes
app.use('/api/auth', authRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/chat', chatRouter);

// ---- ACA session preview proxy -----------------------------------
// Serves on a separate port so the iframe's / maps to the session root.
// Vite's absolute paths (/src/main.jsx, /node_modules/.vite/...) resolve
// correctly because the iframe origin IS the proxy.

// Track which project the preview iframe is showing
let _activePreviewId = null;
export function setActivePreview(projectId) { _activePreviewId = projectId; }

const previewApp = express();
previewApp.use(cors());
previewApp.use(async (req, res) => {
  const reqPath = req.path || '/';
  console.log(`  🔄 Preview: ${req.method} ${reqPath}`);
  try {
    const { getRuntimeService: getRT } = await import('./services/runtime.js');
    const runtime = (await getRT());
    const proxyFn = runtime._fetch?.bind(runtime);
    const projectId = _activePreviewId;

    if (!proxyFn || !projectId) {
      return res.status(503).send('No active ACA preview session');
    }

    const poolBase = runtime.poolDataEndpoint;
    if (!poolBase) return res.status(404).send('Session not found');

    // Build target URL: {poolEndpoint}{path}?identifier={sessionId}&{originalQuery}
    const origQuery = req._parsedUrl.search ? req._parsedUrl.search.slice(1) : '';
    const sep = origQuery ? '&' : '';
    const targetUrl = `${poolBase}${reqPath}?identifier=${projectId}${sep}${origQuery}`;

    const upstream = await proxyFn(targetUrl, { method: req.method });

    // Log non-200 responses for debugging
    if (!upstream.ok) {
      const errBody = await upstream.text();
      console.warn(`  ⚠  Preview proxy: ${upstream.status} for ${reqPath} → ${errBody.slice(0, 100)}`);
      // Return a proper error — don't mask it as text/html
      res.status(upstream.status).type('text/plain').send(`Proxy error ${upstream.status}: ${errBody.slice(0, 200)}`);
      return;
    }

    // Forward all response headers (not just a hardcoded list)
    for (const [key, value] of upstream.headers.entries()) {
      // Skip hop-by-hop headers and transfer-encoding (we buffer the response)
      if (['transfer-encoding', 'connection', 'keep-alive'].includes(key)) continue;
      res.setHeader(key, value);
    }
    res.status(upstream.status);
    const body = Buffer.from(await upstream.arrayBuffer());
    res.send(body);
  } catch (err) {
    console.error('  ✗  Preview proxy error:', err.message);
    res.status(502).type('text/plain').send('Preview proxy error: ' + err.message);
  }
});

const PREVIEW_PORT = parseInt(process.env.PREVIEW_PORT || '3002');

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Error handling
app.use((err, _req, res, _next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// ---- Boot sequence ----
async function boot() {
  console.log('\n  ✦  Copilot Spark server — starting…');

  // 1. Restore saved projects from workspace/
  projectService.init();

  // 2. Initialize runtime (Docker or ACA Dynamic Sessions)
  const runtime = await getRuntimeService();
  await runtime.init();

  // 3. Start listening
  app.listen(config.port, () => {
    console.log(`\n  ✦  Copilot Spark server`);
    console.log(`     http://localhost:${config.port}`);
    console.log(`     Runtime  : ${config.runtime}`);
    console.log(`     Workspace : ${config.workspace.dir}`);
    console.log(`     Model     : ${config.github.model}`);
    console.log(`     Endpoint  : ${config.github.endpoint}`);
  });

  // 4. Start preview proxy (ACA mode only — serves on separate port)
  if (config.runtime === 'aca') {
    previewApp.listen(PREVIEW_PORT, () => {
      console.log(`     Preview   : http://localhost:${PREVIEW_PORT} (ACA proxy)`);
    });
  }
  console.log('');
}

boot().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
