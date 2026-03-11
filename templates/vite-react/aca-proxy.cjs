/**
 * Lightweight reverse proxy that sits in front of Vite inside the ACA container.
 *
 * ACA Dynamic Sessions require `?identifier=xxx` on every request to route
 * to the correct session pod. But Vite breaks when it sees this extra query
 * param — virtual modules like /@react-refresh fail to resolve, and import
 * paths get polluted.
 *
 * This proxy:
 *   1. Listens on port 5173 (what ACA ingress routes to)
 *   2. Strips `identifier` from the query string
 *   3. Forwards the clean request to Vite on port 5174
 *
 * Vite never sees the `identifier` param → everything works normally.
 */

const http = require('http');

const LISTEN_PORT = 5173;  // ACA ingress target
const VITE_PORT = 5174;    // Vite dev server (internal)

const server = http.createServer((req, res) => {
  // Strip ?identifier=xxx and ?api-version=xxx from the URL
  let url = req.url || '/';
  if (url.includes('identifier=') || url.includes('api-version=')) {
    const parsed = new URL(url, 'http://localhost');
    parsed.searchParams.delete('identifier');
    parsed.searchParams.delete('api-version');
    url = parsed.pathname + (parsed.search || '');
  }

  // Forward to Vite
  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: VITE_PORT,
      path: url,
      method: req.method,
      headers: req.headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    },
  );

  proxyReq.on('error', (err) => {
    // Vite not ready yet — return 503
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('Vite not ready: ' + err.message);
  });

  req.pipe(proxyReq, { end: true });
});

server.listen(LISTEN_PORT, '0.0.0.0', () => {
  console.log(`Proxy listening on :${LISTEN_PORT} → Vite :${VITE_PORT}`);
});
