/**
 * ACA Dynamic Sessions runtime service.
 *
 * Implements the same interface as docker.js but uses Azure Container Apps
 * Dynamic Sessions instead of local Docker containers. This enables:
 *   - No Docker Desktop dependency
 *   - Cloud-hosted sandboxed execution
 *   - Multi-tenant support
 *   - Auto-cleanup of idle sessions
 *
 * Requires:
 *   - An ACA Session Pool (Custom Container type with the vite-react image)
 *   - ACA_POOL_ENDPOINT in .env
 *   - Azure credentials (DefaultAzureCredential — az login, managed identity, or SP)
 */

import config from '../config.js';
import { readFileSync } from 'fs';
import { join } from 'path';

const API_VERSION = '2024-10-02-preview';

// The data plane at poolManagementEndpoint uses this audience
const TOKEN_SCOPE = 'https://dynamicsessions.io/.default';
// ARM API uses this audience (for looking up the pool management endpoint)
const ARM_TOKEN_SCOPE = 'https://management.azure.com/.default';

// Cache the Azure credential import (loaded lazily to avoid requiring
// @azure/identity when running in Docker mode)
let _credential = null;
let _tokenCache = { token: null, expiresOn: 0 };

async function getCredential() {
  if (!_credential) {
    try {
      const { DefaultAzureCredential } = await import('@azure/identity');
      _credential = new DefaultAzureCredential();
    } catch {
      throw new Error(
        'ACA runtime requires @azure/identity. Run: cd server && npm install @azure/identity',
      );
    }
  }
  return _credential;
}

async function getAccessToken() {
  // Return cached token if still valid (with 5 min buffer)
  if (_tokenCache.token && _tokenCache.expiresOn > Date.now() + 300_000) {
    return _tokenCache.token;
  }
  const cred = await getCredential();
  const result = await cred.getToken(TOKEN_SCOPE);
  _tokenCache = { token: result.token, expiresOn: result.expiresOnTimestamp };
  return result.token;
}

/* ------------------------------------------------------------------ */

class AcaSessionsService {
  constructor() {
    // ACA_POOL_ENDPOINT is the ARM resource path (used to look up the pool management endpoint)
    this.poolArmPath = config.aca.poolEndpoint;
    // The actual data-plane endpoint (resolved during init())
    this.poolDataEndpoint = null;
    this.sessions = new Map(); // projectId → { sessionId, previewUrl }
  }

  /* ---- helpers -------------------------------------------------- */

  /**
   * Build a URL for the session data-plane API.
   * Custom Container pools use the poolManagementEndpoint directly with
   * `identifier` as a query parameter (no /sessions/ path segment).
   */
  _sessionUrl(sessionId, path = '') {
    return `${this.poolDataEndpoint}${path}?api-version=${API_VERSION}&identifier=${sessionId}`;
  }

  /**
   * Build the preview URL for a session. The pool endpoint + identifier
   * routes to the session's Vite dev server on port 5173.
   */
  _getSessionPreviewUrl(sessionId) {
    return `${this.poolDataEndpoint}/?identifier=${sessionId}`;
  }

  async _fetch(url, options = {}) {
    const token = await getAccessToken();
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });
    return res;
  }

  /* ---- startup -------------------------------------------------- */

  async init() {
    if (!this.poolArmPath) {
      console.warn(
        '  ⚠  ACA_POOL_ENDPOINT is not set. Set it in .env to use ACA Dynamic Sessions.',
      );
      return;
    }
    console.log(`  ☁  ACA Dynamic Sessions — pool: ${this.poolArmPath}`);

    try {
      // 1. Get ARM token to look up the pool's data-plane endpoint
      const cred = await getCredential();
      const armTokenResult = await cred.getToken(ARM_TOKEN_SCOPE);
      const armToken = armTokenResult.token;
      console.log('  ✓  Azure credentials verified');

      // 2. Look up the pool management endpoint from ARM
      //    ACA_POOL_ENDPOINT may be a dynamicsessions.io URL or an ARM path.
      //    Extract the ARM resource path (/subscriptions/...) from either form.
      let armPath = this.poolArmPath;
      if (armPath.includes('://')) {
        armPath = new URL(armPath).pathname;
      }

      const armRes = await fetch(
        `https://management.azure.com${armPath}?api-version=${API_VERSION}`,
        { headers: { Authorization: `Bearer ${armToken}` } },
      );

      if (armRes.ok) {
        const data = await armRes.json();
        this.poolDataEndpoint = data.properties?.poolManagementEndpoint;
        if (this.poolDataEndpoint) {
          console.log(`  ✓  Pool data endpoint: ${this.poolDataEndpoint}`);
        } else {
          console.warn('  ⚠  poolManagementEndpoint not found in pool properties');
        }
      } else {
        console.warn(`  ⚠  Failed to look up pool (${armRes.status}). Trying ACA_POOL_ENDPOINT as-is.`);
      }

      // 3. Fallback: use the configured endpoint directly
      if (!this.poolDataEndpoint) {
        this.poolDataEndpoint = this.poolArmPath;
        console.warn(`  ⚠  Using ACA_POOL_ENDPOINT as data endpoint: ${this.poolDataEndpoint}`);
      }

      // 4. Verify data-plane token works
      await getAccessToken();
      console.log('  ✓  Data-plane token acquired');

    } catch (err) {
      console.error('  ✗  Azure authentication failed:', err.message);
      console.error('     Run "az login" or configure a service principal.');
    }
  }

  /* ---- session lifecycle ---------------------------------------- */

  async startProject(projectId, projectPath) {
    await this.stopProject(projectId); // clean up stale session

    if (!this.poolDataEndpoint) {
      throw new Error('ACA pool endpoint not resolved. Check ACA_POOL_ENDPOINT in .env.');
    }

    console.log(`  ☁  Allocating ACA session for project ${projectId}…`);

    // 1. Verify session is reachable (with retries for cold-start 502/429).
    //    Custom container pools auto-allocate a pod when the identifier is first used.
    const MAX_RETRIES = 10;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const probeUrl = `${this.poolDataEndpoint}/?api-version=${API_VERSION}&identifier=${projectId}`;
        const probeRes = await this._fetch(probeUrl, { method: 'GET' });

        if (probeRes.ok) {
          console.log(`  ☁  Session pod allocated for ${projectId}`);
          break;
        }

        if ((probeRes.status === 502 || probeRes.status === 429) && attempt < MAX_RETRIES) {
          const delay = Math.min(5000 * attempt, 20000);
          const reason = probeRes.status === 429 ? 'pool busy (429)' : 'cold-starting (502)';
          console.log(`  ☁  Session ${reason}, retry ${attempt}/${MAX_RETRIES} in ${delay / 1000}s…`);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }

        if (attempt === MAX_RETRIES) {
          const body = await probeRes.text();
          throw new Error(`Session not ready after ${MAX_RETRIES} retries (${probeRes.status}): ${body}`);
        }
      } catch (err) {
        if (attempt === MAX_RETRIES) throw err;
        console.log(`  ☁  Session probe error, retry ${attempt}/${MAX_RETRIES}…`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }

    const sessionId = projectId;

    // 2. Upload project files to the session.
    //    The container image already has deps installed and Vite running.
    //    Writing files to /opt/viteapp/src/ triggers Vite hot-reload.
    console.log(`  ☁  Uploading project files to session ${sessionId}…`);
    await this._uploadProjectFiles(sessionId, projectPath);

    // 3. If new dependencies were added beyond the base template, install them
    try {
      await this._executeCommand(sessionId, 'cd /opt/viteapp && npm install --prefer-offline 2>&1 | tail -3');
    } catch (err) {
      console.warn(`  ⚠  npm install in session: ${err.message}`);
    }

    // 4. Determine URLs
    //    previewUrl = what the browser/iframe loads (proxied through Express)
    //    acaUrl = direct ACA endpoint for server-side API calls
    const acaUrl = this._getSessionPreviewUrl(sessionId);
    const previewPort = parseInt(process.env.PREVIEW_PORT || '3002');
    const previewUrl = `http://localhost:${previewPort}`;

    this.sessions.set(projectId, { sessionId, previewUrl, acaUrl });

    // Activate this session in the preview proxy
    try {
      const { setActivePreview } = await import('../index.js');
      setActivePreview(projectId);
    } catch { /* may not be available in tests */ }

    console.log(`  ☁  ACA session ${sessionId} ready → ${previewUrl}`);

    return { port: null, previewUrl };
  }

  async stopProject(projectId) {
    const info = this.sessions.get(projectId);
    if (!info) return;

    try {
      const res = await this._fetch(this._sessionUrl(info.sessionId), {
        method: 'DELETE',
      });
      if (res.ok) {
        console.log(`  ☁  ACA session ${info.sessionId} deleted`);
      }
    } catch (err) {
      console.warn(`  ⚠  Failed to delete ACA session: ${err.message}`);
    }

    this.sessions.delete(projectId);
  }

  async installDependencies(projectId) {
    const info = this.sessions.get(projectId);
    if (!info) throw new Error('Session not running');
    return this._executeCommand(info.sessionId, 'cd /opt/viteapp && npm install');
  }

  /* ---- file upload ---------------------------------------------- */

  /**
   * Upload files to the session via the in-container spark-api plugin.
   *
   * The ACA data plane only forwards GET requests to custom containers
   * (POST/PUT/DELETE are blocked). So we use individual GET requests with
   * base64url-encoded file content in query parameters:
   *   GET /__api/write/{filePath}?c={base64url}&identifier={sessionId}
   *
   * Falls back to POST /__api/files for Docker/local environments where
   * POST works fine.
   */
  async _uploadProjectFiles(sessionId, projectPath) {
    const files = this._readLocalFiles(projectPath);
    const entries = Object.entries(files);
    if (entries.length === 0) return;

    // Primary: individual GET requests per file (works through ACA data plane)
    let written = 0;
    let getFailed = false;
    for (const [filePath, content] of entries) {
      try {
        const b64 = Buffer.from(content, 'utf-8').toString('base64url');
        const writeUrl = `${this.poolDataEndpoint}/__api/write/${encodeURIComponent(filePath)}?c=${b64}&identifier=${sessionId}`;
        const wr = await this._fetch(writeUrl, { method: 'GET' });
        if (wr.ok) {
          // Verify the response is actually from our spark-api plugin (JSON with "written" field),
          // not Vite serving index.html as a fallback SPA route.
          const ct = wr.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            written++;
          } else {
            console.warn(`  ⚠  GET write ${filePath}: got ${ct} instead of JSON — plugin may not be loaded`);
            getFailed = true;
          }
        } else {
          console.warn(`  ⚠  GET write ${filePath}: ${wr.status}`);
          getFailed = true;
        }
      } catch (err) {
        console.warn(`  ⚠  GET write ${filePath}: ${err.message}`);
        getFailed = true;
      }
    }

    if (written > 0) {
      console.log(`  ☁  Wrote ${written}/${entries.length} file(s) to session`);
    }

    // Fallback: try batch POST (works in Docker / local environments)
    if (getFailed && written === 0) {
      console.log(`  ⚠  GET writes failed, trying POST batch…`);
      try {
        const apiUrl = `${this.poolDataEndpoint}/__api/files?identifier=${sessionId}`;
        const res = await this._fetch(apiUrl, {
          method: 'POST',
          body: JSON.stringify({ files }),
        });
        if (res.ok) {
          const data = await res.json();
          console.log(`  ☁  Uploaded ${data.written?.length || 0} file(s) via POST`);
        } else {
          console.warn(`  ⚠  POST batch upload also failed (${res.status})`);
        }
      } catch (err) {
        console.warn(`  ⚠  POST batch upload error: ${err.message}`);
      }
    }
  }

  _readLocalFiles(projectPath) {
    const files = {};
    // Only upload files that the AI modifies.
    // Do NOT include vite.config.js, index.html, src/main.jsx, or package.json —
    // those are baked into the container image (with ACA-specific config) and must
    // not be overwritten by the local Docker-mode versions.
    const important = [
      'src/App.jsx',
      'src/App.css',
    ];
    for (const rel of important) {
      try {
        files[rel] = readFileSync(join(projectPath, rel), 'utf-8');
      } catch { /* file doesn't exist yet */ }
    }
    return files;
  }

  /* ---- command execution ---------------------------------------- */

  /**
   * Execute a command in the session via the in-container spark-api plugin.
   * Posts to /__api/exec on the Vite dev server.
   */
  async _executeCommand(sessionId, command) {
    const apiUrl = `${this.poolDataEndpoint}/__api/exec?api-version=${API_VERSION}&identifier=${sessionId}`;
    const res = await this._fetch(apiUrl, {
      method: 'POST',
      body: JSON.stringify({ command, timeoutSeconds: 120 }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Session exec failed (${res.status}): ${body}`);
    }

    const data = await res.json();
    return data.output || '';
  }

  /* ---- session ingress URL -------------------------------------- */

  _getSessionIngressUrl(sessionId) {
    // For custom container pools, the data-plane endpoint + identifier
    // routes directly to the container's ingress port.
    return this._getSessionPreviewUrl(sessionId);
  }

  /* ---- observability -------------------------------------------- */

  async getLogs(projectId, tail = 150) {
    const info = this.sessions.get(projectId);
    if (!info) return 'Session not running';

    try {
      // Execute a command to get recent logs from the Vite process
      return await this._executeCommand(
        info.sessionId,
        `tail -n ${tail} /tmp/vite.log 2>/dev/null || echo "No logs available"`,
      );
    } catch {
      return 'Unable to retrieve logs';
    }
  }

  async getStatus(projectId) {
    const info = this.sessions.get(projectId);
    if (!info) return { running: false };

    // Probe the in-container health endpoint
    try {
      const healthUrl = `${this.poolDataEndpoint}/__api/health?identifier=${info.sessionId}`;
      const res = await this._fetch(healthUrl, { method: 'GET' });
      return {
        running: res.ok,
        previewUrl: info.previewUrl,
        status: res.ok ? 'Running' : 'Unknown',
      };
    } catch {
      return { running: false };
    }
  }

  getPort(projectId) {
    // ACA doesn't use local ports — return null
    return null;
  }

  getPreviewUrl(projectId) {
    return this.sessions.get(projectId)?.previewUrl ?? null;
  }

  /**
   * Returns the direct ACA session URL (for server-side proxy calls).
   * This is NOT for the browser — the browser uses getPreviewUrl() which
   * returns the /api/projects/:id/preview proxy path.
   */
  getDirectSessionUrl(projectId) {
    return this.sessions.get(projectId)?.acaUrl ?? null;
  }

  /* ---- readiness probe ------------------------------------------ */

  async waitForReady(projectId, timeoutMs = 90000) {
    const info = this.sessions.get(projectId);
    if (!info) throw new Error('Session not running');

    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const healthUrl = `${this.poolDataEndpoint}/__api/health?identifier=${info.sessionId}`;
        const res = await this._fetch(healthUrl, { method: 'GET' });
        if (res.ok) return true;
      } catch { /* not ready yet */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  /* ---- compile-error detection ---------------------------------- */

  async checkForCompileErrors(projectId) {
    const info = this.sessions.get(projectId);
    if (!info) return { hasErrors: false, errorText: '' };

    let hasErrors = false;
    let errorText = '';

    const ERROR_PATTERNS = [
      /\[plugin:vite/i,
      /SyntaxError:/,
      /Missing semicolon/,
      /Unexpected token/,
      /Cannot find module/i,
      /Module not found/i,
      /Failed to resolve import/i,
      /Could not resolve/i,
      /ReferenceError:/,
      /TypeError:/,
      /Unterminated string/i,
    ];

    // 1. Check logs
    try {
      const logs = await this.getLogs(projectId, 30);
      for (const pat of ERROR_PATTERNS) {
        if (pat.test(logs)) {
          hasErrors = true;
          errorText = logs;
          break;
        }
      }
    } catch { /* ignore */ }

    // 2. Probe the preview URL for Vite error overlay
    if (!hasErrors && info.previewUrl) {
      try {
        const previewUrl = `${this.poolDataEndpoint}/?identifier=${info.sessionId}`;
        const res = await this._fetch(previewUrl, { method: 'GET' });
        const body = await res.text();
        if (
          body.includes('vite-error-overlay') ||
          body.includes('Internal Server Error') ||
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

export const acaSessionsService = new AcaSessionsService();
