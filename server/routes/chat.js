import { Router } from 'express';
import { copilotService } from '../services/copilot.js';
import { projectService } from '../services/project.js';
import { dockerService } from '../services/docker.js';

export const chatRouter = Router();

/* ---- helpers -------------------------------------------------------- */

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/* ---- POST /api/chat/:projectId -------------------------------------- */

chatRouter.post('/:projectId', async (req, res) => {
  const { projectId } = req.params;
  const { message, model } = req.body;

  const project = projectService.getProject(projectId);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  // SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  try {
    /* 1. Record user message & gather context */
    projectService.addConversationMessage(projectId, 'user', message);
    const conversation = projectService.getConversation(projectId);
    const currentFiles = projectService.getProjectFiles(projectId);

    sse(res, 'status', {
      type: 'generating',
      message: 'Asking Copilot to generate your app…',
    });

    /* 2. Stream the AI response */
    let result = null;

    for await (const chunk of copilotService.generateStream(
      conversation,
      currentFiles,
      { model },
    )) {
      if (chunk.type === 'chunk') {
        sse(res, 'chunk', { content: chunk.content });
      } else if (chunk.type === 'result') {
        result = chunk;
      } else if (chunk.type === 'error') {
        throw new Error(chunk.error);
      }
    }

    if (!result) throw new Error('No valid result from Copilot');

    /* 3. Save the assistant reply */
    projectService.addConversationMessage(
      projectId,
      'assistant',
      result.message,
    );
    sse(res, 'message', { content: result.message });

    /* 4. Write files */
    const fileKeys = Object.keys(result.files);
    if (fileKeys.length > 0) {
      // Sanity check: log file sizes for diagnostics
      for (const [path, content] of Object.entries(result.files)) {
        console.log(`     📄 ${path} (${content.length} chars)`);
      }
      sse(res, 'status', {
        type: 'writing',
        message: `Writing ${fileKeys.length} file(s)…`,
      });
      const written = projectService.writeFiles(projectId, result.files);
      sse(res, 'files', { files: written });
    } else {
      console.warn('  ⚠  No files in result — response may have been truncated');
      sse(res, 'status', {
        type: 'warning',
        message: 'Response contained no files — the model may have been cut off. Try a simpler request.',
      });
    }

    /* 5. Handle new dependencies */
    const hasDeps = Object.keys(result.dependencies ?? {}).length > 0;
    if (hasDeps) {
      projectService.addDependencies(projectId, result.dependencies);
      sse(res, 'status', {
        type: 'dependencies',
        message: 'New dependencies added to package.json…',
      });
    }

    /* 6. Ensure the container is running */
    const containerStatus = await dockerService.getStatus(projectId);

    if (!containerStatus.running) {
      // --- First run or restart ---
      sse(res, 'status', {
        type: 'starting',
        message: 'Starting development server in Docker…',
      });

      const { port } = await dockerService.startProject(
        projectId,
        project.path,
      );
      projectService.updateProject(projectId, { port, status: 'building' });

      sse(res, 'status', {
        type: 'building',
        message: 'Installing dependencies & starting Vite…',
      });

      const ready = await dockerService.waitForReady(projectId, 90000);

      if (ready) {
        // Vite is responding, but check for compile errors (error overlay)
        await sleep(2000);
        const { hasErrors, errorText } = await dockerService.checkForCompileErrors(projectId);

        if (hasErrors) {
          sse(res, 'status', {
            type: 'error',
            message: 'Compile errors detected — attempting auto‑fix…',
          });
          await autoFix(projectId, conversation, projectService.getProjectFiles(projectId), errorText, res, 1, model);
        } else {
          projectService.updateProject(projectId, { status: 'running' });
          sse(res, 'status', {
            type: 'ready',
            message: 'App is ready!',
            previewUrl: `http://localhost:${port}`,
          });
        }
      } else {
        const logs = await dockerService.getLogs(projectId);
        sse(res, 'status', {
          type: 'error',
          message: 'Build may have errors — attempting auto‑fix…',
          logs: logs.slice(-2000),
        });
        await autoFix(projectId, conversation, currentFiles, logs, res, 1, model);
      }
    } else {
      // --- Container already running ---
      if (hasDeps) {
        sse(res, 'status', {
          type: 'installing',
          message: 'Installing new packages…',
        });
        try {
          await dockerService.installDependencies(projectId);
        } catch (err) {
          console.warn('npm install in container failed:', err.message);
        }
      }

      // Let Vite pick up the file changes (watcher + HMR invalidation)
      await sleep(4000);

      const port = dockerService.getPort(projectId);
      console.log(`     📦 Container already running on port ${port}, checking for errors…`);

      // Check for compile errors directly (don't re-check readiness — it's already up)
      const { hasErrors, errorText } = await dockerService.checkForCompileErrors(projectId);

      if (hasErrors) {
        console.log('     ❌ Compile errors detected after update');
        sse(res, 'status', {
          type: 'error',
          message: 'Compile errors detected — attempting auto‑fix…',
        });
        await autoFix(
          projectId,
          conversation,
          projectService.getProjectFiles(projectId),
          errorText,
          res,
          1,
          model,
        );
      } else {
        console.log('     ✅ No compile errors — sending ready event');
        sse(res, 'status', {
          type: 'ready',
          message: 'Changes applied!',
          previewUrl: `http://localhost:${port}`,
        });
      }
    }
  } catch (err) {
    console.error('Chat error:', err);
    sse(res, 'error', { message: err.message });
  } finally {
    sse(res, 'done', {});
    res.end();
  }
});

/* ---- auto-fix loop ------------------------------------------------- */

async function autoFix(
  projectId,
  conversation,
  currentFiles,
  errorLogs,
  res,
  attempt = 1,
  model,
) {
  const MAX_ATTEMPTS = 3;
  if (attempt > MAX_ATTEMPTS) {
    sse(res, 'error', {
      message: `Could not fix build errors after ${MAX_ATTEMPTS} attempts. Check the logs or fix manually.`,
    });
    return;
  }

  try {
    sse(res, 'status', {
      type: 'fixing',
      message: `Auto-fix attempt ${attempt} of ${MAX_ATTEMPTS}…`,
    });

    const result = await copilotService.fixBuildErrors(
      conversation,
      currentFiles,
      errorLogs,
      { model },
    );

    if (Object.keys(result.files).length > 0) {
      projectService.writeFiles(projectId, result.files);
      sse(res, 'files', { files: Object.keys(result.files) });
    }

    if (Object.keys(result.dependencies ?? {}).length > 0) {
      const changed = projectService.addDependencies(
        projectId,
        result.dependencies,
      );
      if (changed) {
        try {
          await dockerService.installDependencies(projectId);
        } catch { /* best effort */ }
      }
    }

    await sleep(3000);

    const port = dockerService.getPort(projectId);
    const ready = await dockerService.waitForReady(projectId, 20000);

    if (ready) {
      projectService.updateProject(projectId, { status: 'running' });
      sse(res, 'status', {
        type: 'ready',
        message: 'Fixed! App is ready.',
        previewUrl: `http://localhost:${port}`,
      });
      projectService.addConversationMessage(
        projectId,
        'assistant',
        `[Auto-fix] ${result.message}`,
      );
    } else {
      const freshLogs = await dockerService.getLogs(projectId);
      await autoFix(
        projectId,
        conversation,
        projectService.getProjectFiles(projectId),
        freshLogs,
        res,
        attempt + 1,
        model,
      );
    }
  } catch (err) {
    sse(res, 'error', { message: `Auto-fix error: ${err.message}` });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
