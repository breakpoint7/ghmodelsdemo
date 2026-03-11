/**
 * Vite plugin that adds a simple file-write and exec API.
 *
 * ACA Dynamic Sessions (Custom Container) don't provide file upload or
 * exec APIs — those only exist for Code Interpreter pools. This plugin
 * adds equivalent endpoints as Vite dev server middleware:
 *
 *   GET  /__api/write/{path}?c={base64url} — write a single file (GET-based for ACA compat)
 *   POST /__api/files   — write files to disk (batch, works in Docker mode)
 *   POST /__api/exec    — execute a shell command
 *   GET  /__api/health  — health check
 *
 * The ACA data plane only forwards GET requests to custom containers,
 * so file writes use GET with base64url-encoded content in query params.
 *
 * All endpoints expect/return JSON. Files are written relative to /opt/viteapp.
 */

import { writeFileSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { execSync } from 'child_process';

const APP_ROOT = '/opt/viteapp';

export function sparkApi() {
  return {
    name: 'spark-api',
    configureServer(server) {
      // Parse JSON body helper
      function parseBody(req) {
        return new Promise((resolve, reject) => {
          let body = '';
          req.on('data', (chunk) => (body += chunk));
          req.on('end', () => {
            try { resolve(JSON.parse(body)); }
            catch { reject(new Error('Invalid JSON')); }
          });
          req.on('error', reject);
        });
      }

      server.middlewares.use(async (req, res, next) => {
        // Only handle /__api/* routes
        if (!req.url.startsWith('/__api/')) return next();

        const parsed = new URL(req.url, 'http://localhost');
        const path = parsed.pathname;

        try {
          // ---- Health check ----
          if (path === '/__api/health' && req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          // ---- Write single file (GET-based for ACA compatibility) ----
          if (path.startsWith('/__api/write/') && req.method === 'GET') {
            const filePath = decodeURIComponent(path.slice('/__api/write/'.length));
            const b64Content = parsed.searchParams.get('c');
            if (!filePath || !b64Content) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Missing path or content' }));
              return;
            }
            const content = Buffer.from(b64Content, 'base64url').toString('utf-8');
            const abs = resolve(APP_ROOT, filePath);
            if (!abs.startsWith(APP_ROOT)) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Path outside app root' }));
              return;
            }
            mkdirSync(dirname(abs), { recursive: true });
            writeFileSync(abs, content, 'utf-8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ written: [filePath] }));
            return;
          }

          // ---- Write files (POST batch — works in Docker mode) ----
          if (path === '/__api/files' && req.method === 'POST') {
            const { files } = await parseBody(req);
            const written = [];
            for (const [filePath, content] of Object.entries(files || {})) {
              const abs = resolve(APP_ROOT, filePath);
              // Security: ensure we're writing inside APP_ROOT
              if (!abs.startsWith(APP_ROOT)) continue;
              mkdirSync(dirname(abs), { recursive: true });
              writeFileSync(abs, content, 'utf-8');
              written.push(filePath);
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ written }));
            return;
          }

          // ---- Execute command ----
          if (path === '/__api/exec' && req.method === 'POST') {
            const { command, timeoutSeconds = 60 } = await parseBody(req);
            let output = '';
            try {
              output = execSync(command, {
                cwd: APP_ROOT,
                timeout: timeoutSeconds * 1000,
                encoding: 'utf-8',
                stdio: ['pipe', 'pipe', 'pipe'],
              });
            } catch (err) {
              output = err.stdout || '' + '\n' + (err.stderr || '');
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ output }));
            return;
          }

          // Unknown /__api/ route
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found' }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
    },
  };
}
