import { Router } from 'express';
import { projectService } from '../services/project.js';
import { dockerService } from '../services/docker.js';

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
  const container = await dockerService.getStatus(project.id);
  res.json({ ...project, container });
});

/* ---- Delete project ----------------------------------------------- */
projectsRouter.delete('/:id', async (req, res) => {
  await dockerService.stopProject(req.params.id);
  projectService.deleteProject(req.params.id);
  res.json({ ok: true });
});

/* ---- Start project container -------------------------------------- */
projectsRouter.post('/:id/start', async (req, res) => {
  const project = projectService.getProject(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  try {
    const { port } = await dockerService.startProject(project.id, project.path);
    projectService.updateProject(project.id, { port, status: 'building' });

    // Wait for Vite to be ready before responding
    const ready = await dockerService.waitForReady(project.id, 90000);
    if (ready) {
      projectService.updateProject(project.id, { status: 'running' });
    } else {
      projectService.updateProject(project.id, { status: 'error' });
    }

    res.json({ port, previewUrl: `http://localhost:${port}`, ready });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ---- Stop project container --------------------------------------- */
projectsRouter.post('/:id/stop', async (req, res) => {
  await dockerService.stopProject(req.params.id);
  projectService.updateProject(req.params.id, { port: null, status: 'idle' });
  res.json({ ok: true });
});

/* ---- Get container logs ------------------------------------------- */
projectsRouter.get('/:id/logs', async (req, res) => {
  const logs = await dockerService.getLogs(req.params.id);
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
