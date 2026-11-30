// A throwaway static file server for testing the marketplace against this
// repository without making it public: point the client at this server via
// VITE_TELIUM_THEMES_URL, and every cssUrl/thumbnailUrl in the catalog
// resolves to your machine. CORS is open on purpose — the dev client is a
// different origin. Binds 127.0.0.1 only. Not a production server.
//
// While it runs it also keeps the checkout in step with GitHub: once a
// minute it fetches, pulls when main has moved, and rebuilds the catalog
// with local URLs — so a merged submission appears here (and, within the
// client's refresh interval, in the app) without anyone touching a terminal.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const ROOT = process.cwd();
const PORT = Number(process.argv[2] || process.env.PORT || 8787);
const LOCAL_BASE = `http://127.0.0.1:${PORT}`;
const SYNC_MS = Number(process.env.THEMES_SYNC_MS || 60_000);

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.md': 'text/plain; charset=utf-8',
};

const execFileAsync = promisify(execFile);
const git = (...args) => execFileAsync('git', args, { cwd: ROOT, encoding: 'utf8' }).then(
  (out) => String(out.stdout).trim(),
);

/// Async end to end: a sync that hits a slow GitHub round-trip must never
/// block the HTTP event loop — it used to run git synchronously, and every
/// theme download that started during the 30-second window stalled until git
/// came back, freezing the client's download bar against a dead connection.
async function syncOnce() {
  try {
    await git('fetch', 'origin', 'main');
    const behind = await git('rev-list', '--count', 'HEAD..origin/main');
    if (behind === '0') return;
    console.log(`main is ${behind} commit${behind === '1' ? '' : 's'} behind — pulling`);
    // The local copy of catalog.json carries local URLs and is rebuilt right
    // after the pull, so discard it first: keeping it would conflict with the
    // upstream catalog on every sync.
    try { await git('checkout', '--', 'catalog.json'); } catch { /* not modified */ }
    await git('pull', '--rebase', '--autostash', 'origin', 'main');
    await execFileAsync(process.execPath, ['scripts/build-catalog.mjs', '--no-counts'], {
      cwd: ROOT,
      env: { ...process.env, THEMES_CDN_BASE: process.env.THEMES_CDN_BASE || LOCAL_BASE },
    });
    console.log('catalog rebuilt for local serving');
  } catch (error) {
    console.log(`sync skipped: ${error.message.split('\n')[0]}`);
  }
}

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
    // Content-Length is what turns the client's download bar from a pulsing
    // guess into a real percentage — serve it, don't make Node chunk.
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`themes dev server on http://127.0.0.1:${PORT}/ (Ctrl+C to stop)`);
  console.log(`  client:  VITE_TELIUM_THEMES_URL=http://127.0.0.1:${PORT}/catalog.json`);
  console.log(`  syncing main from origin every ${Math.round(SYNC_MS / 1000)}s (merged themes arrive automatically)`);
  syncOnce();
  setInterval(syncOnce, SYNC_MS).unref();
});
