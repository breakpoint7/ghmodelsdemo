import Docker from 'dockerode';
import config from '../config.js';

class DockerService {
  constructor() {
    // On Windows, dockerode auto-detects the Docker Desktop named pipe
    this.docker = new Docker();
    this.containers = new Map(); // projectId → { containerId, port }
    this.nextPort = config.docker.basePort;
    this.baseImage = config.docker.image;
    this.usedPorts = new Set();
  }

  /* ---- startup cleanup ------------------------------------------ */
  /**
   * Called once at server boot. Removes any orphaned spark-* containers
   * left over from a previous run and scans for used ports so we don't
   * collide.
   */
  async init() {
    try {
      const allContainers = await this.docker.listContainers({ all: true });
      const sparkContainers = allContainers.filter((c) =>
        c.Names.some((n) => n.startsWith('/spark-')),
      );

      for (const info of sparkContainers) {
        const name = info.Names[0].replace(/^\//, '');
        console.log(`  🧹 Cleaning up orphaned container: ${name}`);
        try {
          const c = this.docker.getContainer(info.Id);
          if (info.State === 'running') {
            await c.stop({ t: 3 }).catch(() => {});
          }
          await c.remove({ force: true }).catch(() => {});
        } catch { /* best effort */ }
      }

      if (sparkContainers.length > 0) {
        console.log(`  🧹 Removed ${sparkContainers.length} orphaned container(s)`);
      }

      // Also try to remove orphaned volumes named spark-*-modules
      try {
        const volumes = await this.docker.listVolumes();
        const sparkVols = (volumes.Volumes || []).filter((v) =>
          v.Name.startsWith('spark-') && v.Name.endsWith('-modules'),
        );
        for (const vol of sparkVols) {
          try {
            await this.docker.getVolume(vol.Name).remove();
          } catch { /* in use or already gone */ }
        }
      } catch { /* ignore */ }
    } catch (err) {
      console.warn('  ⚠  Docker cleanup failed (is Docker running?):', err.message);
    }
  }

  /* ---- image management ----------------------------------------- */
  async ensureBaseImage() {
    try {
      await this.docker.getImage(this.baseImage).inspect();
    } catch {
      throw new Error(
        `Docker base image '${this.baseImage}' not found.\n` +
          `Run:  npm run docker:build-base`,
      );
    }
  }

  /* ---- port allocation ------------------------------------------ */
  allocatePort() {
    // Skip ports that are already in use
    while (this.usedPorts.has(this.nextPort)) {
      this.nextPort++;
    }
    const port = this.nextPort++;
    this.usedPorts.add(port);
    return port;
  }

  freePort(port) {
    this.usedPorts.delete(port);
  }

  getPort(projectId) {
    return this.containers.get(projectId)?.port ?? null;
  }

  getPreviewUrl(projectId) {
    const port = this.getPort(projectId);
    return port ? `http://localhost:${port}` : null;
  }

  getDirectSessionUrl(projectId) {
    // Docker mode — same as preview URL (no auth proxy needed)
    return this.getPreviewUrl(projectId);
  }

  /* ---- container lifecycle -------------------------------------- */
  async startProject(projectId, projectPath) {
    await this.stopProject(projectId); // clean up stale container

    const port = this.allocatePort();

    // Normalise the mount path for Docker (handles Windows)
    let mountPath = projectPath.replace(/\\/g, '/');
    if (/^[A-Za-z]:/.test(mountPath)) {
      // C:/Users/… → /c/Users/…
      mountPath = '/' + mountPath[0].toLowerCase() + mountPath.slice(2);
    }

    const container = await this.docker.createContainer({
      Image: this.baseImage,
      name: `spark-${projectId}`,
      ExposedPorts: { '5173/tcp': {} },
      HostConfig: {
        Binds: [
          `${mountPath}:/app`,
          `spark-${projectId}-modules:/app/node_modules`,
        ],
        PortBindings: {
          '5173/tcp': [{ HostPort: String(port) }],
        },
      },
      WorkingDir: '/app',
    });

    await container.start();

    this.containers.set(projectId, { containerId: container.id, port });
    console.log(`  ▶  Container spark-${projectId} started → localhost:${port}`);
    return { containerId: container.id, port };
  }

  async stopProject(projectId) {
    const info = this.containers.get(projectId);
    const tryRemove = async (ref) => {
      try {
        const c = this.docker.getContainer(ref);
        try { await c.stop({ t: 3 }); } catch { /* already stopped */ }
        try { await c.remove({ force: true }); } catch { /* already removed */ }
      } catch { /* container doesn't exist */ }
    };

    if (info) {
      await tryRemove(info.containerId);
      this.freePort(info.port);
    }
    await tryRemove(`spark-${projectId}`);
    this.containers.delete(projectId);
  }

  async installDependencies(projectId) {
    const info = this.containers.get(projectId);
    if (!info) throw new Error('Container not running');

    const container = this.docker.getContainer(info.containerId);
    const exec = await container.exec({
      Cmd: ['npm', 'install'],
      AttachStdout: true,
      AttachStderr: true,
      WorkingDir: '/app',
    });

    const stream = await exec.start({});
    return new Promise((resolve, reject) => {
      let output = '';
      stream.on('data', (chunk) => {
        output += chunk.toString();
      });
      stream.on('end', () => resolve(output));
      stream.on('error', reject);
    });
  }

  /* ---- observability -------------------------------------------- */
  async getLogs(projectId, tail = 150) {
    const info = this.containers.get(projectId);
    if (!info) return 'Container not running';
    try {
      const c = this.docker.getContainer(info.containerId);
      const logs = await c.logs({
        stdout: true,
        stderr: true,
        tail,
        timestamps: false,
      });
      return logs.toString('utf-8');
    } catch {
      return 'Unable to retrieve logs';
    }
  }

  async getStatus(projectId) {
    const info = this.containers.get(projectId);
    if (!info) return { running: false };
    try {
      const c = this.docker.getContainer(info.containerId);
      const data = await c.inspect();
      return {
        running: data.State.Running,
        port: info.port,
        status: data.State.Status,
      };
    } catch {
      return { running: false };
    }
  }

  /* ---- readiness probe ------------------------------------------ */
  async waitForReady(projectId, timeoutMs = 60000) {
    const info = this.containers.get(projectId);
    if (!info) throw new Error('Container not running');

    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const res = await fetch(`http://localhost:${info.port}`, {
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok || res.status === 304) return true;
      } catch { /* not ready yet */ }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  /* ---- compile-error detection ----------------------------------- */
  /**
   * Check container logs and response body for Vite / Babel / React errors.
   * Returns { hasErrors, errorText } — errorText is the relevant snippet.
   */
  async checkForCompileErrors(projectId) {
    const info = this.containers.get(projectId);
    if (!info) return { hasErrors: false, errorText: '' };

    // Gather signals from logs and the Vite response body
    let errorText = '';
    let hasErrors = false;

    const ERROR_PATTERNS = [
      /\[plugin:vite/i,
      /SyntaxError:/,
      /Missing semicolon/,
      /Unexpected token/,
      /Cannot find module/i,
      /Module not found/i,
      /Failed to resolve import/i,
      /ENOENT.*src\//i,
      /Could not resolve/i,
      /ReferenceError:/,
      /TypeError:/,
      /Unterminated string/i,
    ];

    // 1. Check container logs (only recent lines to avoid false positives from npm install)
    try {
      const logs = await this.getLogs(projectId, 30);
      for (const pat of ERROR_PATTERNS) {
        if (pat.test(logs)) {
          hasErrors = true;
          errorText = logs;
          console.log(`     🔍 Error pattern matched in logs: ${pat}`);
          break;
        }
      }
    } catch { /* ignore */ }

    // 2. Fetch the HTML response — Vite injects an error overlay in the HTML
    if (!hasErrors) {
      try {
        const res = await fetch(`http://localhost:${info.port}`, {
          signal: AbortSignal.timeout(3000),
        });
        const body = await res.text();
        // Vite renders a <pre> with errors or an error overlay script
        if (
          body.includes('vite-error-overlay') ||
          body.includes('Internal Server Error') ||
          body.includes('504 Gateway') ||
          body.includes('[plugin:vite')
        ) {
          hasErrors = true;
          errorText = body.slice(0, 3000);
        }
      } catch { /* ignore */ }
    }

    return { hasErrors, errorText: errorText.slice(0, 4000) };
  }
}

export const dockerService = new DockerService();
