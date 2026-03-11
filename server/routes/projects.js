import { Router } from 'express';
import { projectService } from '../services/project.js';
import { runtimeService } from '../services/runtime.js';

export const projectsRouter = Router();

/* ---- List projects ------------------------------------------------ */
projectsRouter.get('/', (_req, res) => {
  res.json(projectService.listProjects());
});

/* ---- Create project ----------------------------------------------- */
projectsRouter.post('/', (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  const project = projectService.createProject(name, description);
  res.status(201).json(project);
});

/* ---- Get project details ------------------------------------------ */
projectsRouter.get('/:id', async (req, res) => {
  const project = projectService.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  const runtime = runtimeService();
  const container = await runtime.getStatus(project.id);
  res.json({ ...project, container });
});

/* ---- Delete project ----------------------------------------------- */
projectsRouter.delete('/:id', async (req, res) => {
  const runtime = runtimeService();
  await runtime.stopProject(req.params.id);
  projectService.deleteProject(req.params.id);
  res.json({ ok: true });
});

/* ---- Start project ------------------------------------------------ */
projectsRouter.post('/:id/start', async (req, res) => {
  const project = projectService.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  try {
    const runtime = runtimeService();
    await runtime.startProject(project.id, project.path);
    projectService.updateProject(project.id, { status: 'building' });

    // Wait for Vite to be ready before responding
    const ready = await runtime.waitForReady(project.id, 90000);
    if (ready) {
      projectService.updateProject(project.id, { status: 'running' });
    } else {
      projectService.updateProject(project.id, { status: 'error' });
    }

    const previewUrl = runtime.getPreviewUrl(project.id);
    res.json({ previewUrl, ready });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ---- Stop project ------------------------------------------------- */
projectsRouter.post('/:id/stop', async (req, res) => {
  const runtime = runtimeService();
  await runtime.stopProject(req.params.id);
  projectService.updateProject(req.params.id, { port: null, status: 'idle' });
  res.json({ ok: true });
});

/* ---- Activate preview for a project ------------------------------- */
projectsRouter.post('/:id/activate', async (req, res) => {
  const project = projectService.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });

  const runtime = runtimeService();
  const status = await runtime.getStatus(project.id);

  if (status.running) {
    // Switch the preview proxy to this project's session
    try {
      const { setActivePreview } = await import('../index.js');
      setActivePreview(project.id);
    } catch { /* ignore */ }

    const previewUrl = runtime.getPreviewUrl(project.id);
    res.json({ previewUrl, active: true });
  } else {
    res.json({ previewUrl: null, active: false });
  }
});

/* ---- Get logs ----------------------------------------------------- */
projectsRouter.get('/:id/logs', async (req, res) => {
  const runtime = runtimeService();
  const logs = await runtime.getLogs(req.params.id);
  res.json({ logs });
});

/* ---- Get project source files ------------------------------------- */
projectsRouter.get('/:id/files', (req, res) => {
  try {
    const files = projectService.getProjectFiles(req.params.id);
    res.json(files);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});
