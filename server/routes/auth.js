import { Router } from 'express';
import { copilotAuth } from '../services/copilot-auth.js';
import config from '../config.js';

export const authRouter = Router();

/* ---- GET /api/auth/status ----------------------------------------- */
authRouter.get('/status', (_req, res) => {
  const status = copilotAuth.getStatus();

  // Always report 'pending' if a device flow is in progress,
  // even if GITHUB_TOKEN is set (the user explicitly chose to log in)
  if (status.status === 'pending') {
    return res.json(status);
  }

  // If not signed in via OAuth but GITHUB_TOKEN is set, report as fallback-ready
  if (status.status === 'signed-out' && config.github.token) {
    return res.json({
      ...status,
      status: 'fallback',
      fallback: true,
      message: 'Using GitHub Models API (GITHUB_TOKEN). Sign in for Copilot premium.',
    });
  }

  res.json(status);
});

/* ---- POST /api/auth/login ----------------------------------------- */
/* Starts the device flow and returns the user code + verification URL. */
authRouter.post('/login', async (_req, res) => {
  try {
    const deviceFlow = await copilotAuth.startDeviceFlow();
    res.json({
      userCode: deviceFlow.userCode,
      verificationUri: deviceFlow.verificationUri,
      expiresIn: deviceFlow.expiresIn,
    });

    // Start polling in the background — don't block the response
    copilotAuth
      .pollForToken(deviceFlow.deviceCode, deviceFlow.interval)
      .catch((err) => {
        console.error('  ✗  Device flow polling failed:', err.message);
        copilotAuth.status = 'error';
        copilotAuth.error = err.message;
      });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ---- POST /api/auth/logout ---------------------------------------- */
authRouter.post('/logout', (_req, res) => {
  copilotAuth.signOut();
  res.json({ ok: true });
});
