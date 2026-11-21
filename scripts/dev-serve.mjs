// A throwaway static file server for testing the marketplace against this
// repository without making it public: point the client at this server via
// VITE_TELIUM_THEMES_URL and rebuild the catalog with THEMES_CDN_BASE set to
// the same address, so every cssUrl/thumbnailUrl in the catalog resolves to
// your machine. CORS is open on purpose — the dev client is a different
// origin. Binds 127.0.0.1 only. Not a production server.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';

const ROOT = process.cwd();
const PORT = Number(process.argv[2] || process.env.PORT || 8787);

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.md': 'text/plain; charset=utf-8',
};

const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    // normalize() keeps the path inside ROOT when it contains ../ segments.
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, path === '/' ? 'catalog.json' : path);
    if (!file.startsWith(ROOT)) throw new Error('outside root');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`themes dev server on http://127.0.0.1:${PORT}/ (Ctrl+C to stop)`);
  console.log(`  client:  VITE_TELIUM_THEMES_URL=http://127.0.0.1:${PORT}/catalog.json`);
  console.log(`  catalog: THEMES_CDN_BASE=http://127.0.0.1:${PORT} node scripts/build-catalog.mjs --no-counts`);
});
