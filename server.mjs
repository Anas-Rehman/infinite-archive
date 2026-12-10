/* ============================================================
   Infinite Archive · local development server
   ------------------------------------------------------------
   Serves the static site and injects API keys from .env into
   index.html at request time. Nothing is written to disk, and
   the deployed site never sees these keys.

   Usage:  node server.mjs      (or set PORT=...)
   ============================================================ */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8137;

function parseEnv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

let env = {};
try {
  env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));
} catch {
  // no .env: the site still runs, keyed collections simply stay locked
}

const KEY_MAP = {
  smithsonian: 'SMITHSONIAN_API_KEY',
  europeana: 'EUROPEANA_API_KEY',
  dpla: 'DPLA_API_KEY',
  harvard: 'HARVARD_API_KEY',
};

const localKeys = {};
for (const [sourceId, envName] of Object.entries(KEY_MAP)) {
  if (env[envName]) localKeys[sourceId] = env[envName];
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    // never serve dotfiles (.env, .gitignore, .vercel …)
    if (pathname.split('/').some((seg) => seg.startsWith('.'))) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    // the local mirror exposes only its manifest and images, never the SQLite DB
    if (
      pathname.startsWith('/cosmos-mirror/') &&
      !pathname.startsWith('/cosmos-mirror/manifest/') &&
      !pathname.startsWith('/cosmos-mirror/images/')
    ) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    const info = await stat(file);
    if (info.isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    let body = await readFile(file);
    if (pathname === '/index.html' && Object.keys(localKeys).length) {
      const inject = `<script>window.IA_LOCAL_KEYS = ${JSON.stringify(localKeys)};</script>\n`;
      body = body
        .toString('utf8')
        .replace('<script src="js/app.js"></script>', inject + '<script src="js/app.js"></script>');
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': pathname === '/index.html' ? 'no-store' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(err?.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
    res.end(err?.code === 'ENOENT' ? 'Not found' : 'Server error');
  }
});

server.listen(PORT, () => {
  const loaded = Object.keys(localKeys);
  console.log(`Infinite Archive → http://localhost:${PORT}`);
  console.log(loaded.length ? `Local .env keys loaded for: ${loaded.join(', ')}` : 'No local .env keys found.');
});
