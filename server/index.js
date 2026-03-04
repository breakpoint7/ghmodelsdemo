import express from 'express';
import cors from 'cors';
import config from './config.js';
import { chatRouter } from './routes/chat.js';
import { projectsRouter } from './routes/projects.js';
import { authRouter } from './routes/auth.js';
import { projectService } from './services/project.js';
import { dockerService } from './services/docker.js';

const app = express();

// Middleware
app.use(cors({ origin: ['http://localhost:5174', 'http://127.0.0.1:5174'] }));
app.use(express.json({ limit: '10mb' }));

// Routes
app.use('/api/auth', authRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/chat', chatRouter);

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

  // 2. Clean up orphaned Docker containers from previous runs
  await dockerService.init();

  // 3. Start listening
  app.listen(config.port, () => {
    console.log(`\n  ✦  Copilot Spark server`);
    console.log(`     http://localhost:${config.port}`);
    console.log(`     Workspace : ${config.workspace.dir}`);
    console.log(`     Model     : ${config.github.model}`);
    console.log(`     Endpoint  : ${config.github.endpoint}\n`);
  });
}

boot().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
