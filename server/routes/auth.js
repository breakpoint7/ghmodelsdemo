import { Router } from 'express';
import config from '../config.js';

export const authRouter = Router();

/* ---- GET /api/auth/status ----------------------------------------- */
/* Reports whether the server has a valid GITHUB_TOKEN configured.     */
authRouter.get('/status', (_req, res) => {
  if (config.github.token) {
    return res.json({
      status: 'authenticated',
      message: `Using GitHub Models API (${config.github.model})`,
      runtime: config.runtime,
    });
  }

  res.json({
    status: 'no-token',
    message: 'GITHUB_TOKEN is not set. Add it to your .env file.',
    runtime: config.runtime,
  });
});

/* ---- GET /api/auth/models ----------------------------------------- */
/* Returns the list of available models and the current default.        */
authRouter.get('/models', (_req, res) => {
  res.json({
    defaultModel: config.github.model,
    models: config.github.availableModels,
  });
});
