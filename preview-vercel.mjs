/**
 * Runs the production build the way Vercel does, on your own machine: the CDN serves client/dist, and every /api request goes to the
 * single serverless bundle api/index.mjs (vercel.json rewrites /api/... to it). Use it to check a deployment before pushing.
 *
 *   npm run build:vercel-local && DATABASE_URL=... SESSION_PEPPER=... npm run preview:vercel
 *
 * It needs the same environment variables as the real deployment (see .env.example and DEPLOY.md), and a database that is empty or
 * already set up (not a demo database: a deployment refuses to serve simulated data).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NODE_ENV ??= 'production';
const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'client', 'dist');
const bundle = path.join(root, 'api', 'index.mjs');
if (!fs.existsSync(bundle)) throw new Error('api/index.mjs is missing. Run: npm run build:api');
if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('client/dist is missing. Run: npm run build');

const { default: app } = await import(pathToFileURL(bundle).href);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain' };

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://local');
  if (pathname.startsWith('/api/') || pathname === '/api') return app(req, res);
  // Like Vercel: a file that exists is served as is; anything else is the single-page app.
  const wanted = path.normalize(path.join(dist, decodeURIComponent(pathname)));
  const file = wanted.startsWith(dist) && fs.existsSync(wanted) && fs.statSync(wanted).isFile() ? wanted : path.join(dist, 'index.html');
  res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', file.endsWith('index.html') ? 'no-store' : 'public, max-age=3600');
  fs.createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT ?? 3100);
server.listen(port, '0.0.0.0', () => console.log(`Vercel-style preview on http://0.0.0.0:${port} (API from api/index.mjs)`));
