// Rebuilds catalog.json from themes/ and refreshes download counts from the
// jsDelivr stats API, which counts per-file hits for anything this repo
// serves through cdn.jsdelivr.net/gh/<owner>/<repo>@main/....
//
// The catalog is the one file the Telium client fetches, so every URL in it
// is a CDN URL (cacheable, GitHub-backed) and the counts are hits on the
// theme's own .theme.css file over the trailing window jsDelivr exposes —
// an honest approximation of installs, labelled as downloads.

import { readdirSync, statSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseThemeMeta, parseStringsJson, ASSET_TYPES, MAX_ASSETS } from './validate-theme.mjs';

const THEMES_DIR = 'themes';
const DOWNLOADS_FILE = 'data/downloads.json';
const CATALOG_FILE = 'catalog.json';

const repoSlug = () => {
  // The repo remote is the source of truth for owner/name; overridable for forks.
  const fallback = 'telium-chat/themes';
  try {
    const origin = execGit('git', 'remote', 'get-url', 'origin');
    const match = origin.match(/github\.com[/:](.+?)(?:\.git)?$/);
    return match ? match[1] : fallback;
  } catch {
    return fallback;
  }
};

const execGit = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim();

/// Where the client should load theme files from. The default is jsDelivr's
/// GitHub CDN. `THEMES_CDN_BASE` overrides it — for testing without making
/// the repo public: point it at `http://127.0.0.1:8787` with
/// `scripts/dev-serve.mjs` running, and every URL in the catalog comes from
/// your machine. Must be https in production; only local http is sensible.
const cdnBase = () => {
  const base = process.env.THEMES_CDN_BASE;
  if (base) return base.replace(/\/+$/, '');
  return `https://cdn.jsdelivr.net/gh/${repoSlug()}@main`;
};

const STATS_URL = (repo) => `https://data.jsdelivr.com/v1/stats/packages/gh/${repo}@main/files?period=month`;

export async function fetchDownloadCounts({ repo = jsDelivrBase(), fetchImpl = globalThis.fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetchImpl(STATS_URL(repo), { signal: controller.signal });
    if (!response.ok) throw new Error(`stats API answered ${response.status}`);
    const files = await response.json();
    const counts = {};
    for (const file of Array.isArray(files) ? files : []) {
      const match = typeof file.name === 'string' && file.hits
        ? file.name.match(/^\/themes\/([a-z0-9-]+)\/.*\.theme\.css$/)
        : null;
      if (match && Number.isFinite(file.hits.total)) counts[match[1]] = file.hits.total;
    }
    return counts;
  } finally {
    clearTimeout(timer);
  }
}

export function buildCatalog({ root = process.cwd(), counts = {} } = {}) {
  const themesDir = join(root, THEMES_DIR);
  const themes = [];
  for (const id of readdirSync(themesDir).sort()) {
    const dir = join(themesDir, id);
    let stat;
    try { stat = statSync(dir); } catch { continue; }
    if (!stat.isDirectory()) continue;
    const cssPath = join(dir, `${id}.theme.css`);
    let css;
    try { css = readFileSync(cssPath, 'utf8'); } catch {
      throw new Error(`themes/${id} has no ${id}.theme.css — run scripts/validate-theme.mjs --all themes`);
    }
    const meta = parseThemeMeta(css);
    if (!meta) throw new Error(`themes/${id} has no readable header`);
    themes.push({
      id,
      name: meta.name,
      author: meta.author,
      version: meta.version || null,
      description: meta.description,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      license: meta.license || null,
      downloads: counts[id] || 0,
      thumbnailUrl: thumbnailUrlFor(id, dir),
      cssUrl: cssUrlFor(id),
      assets: assetsFor(id, dir),
      strings: stringsFor(dir),
    });
  }
  return { generatedAt: new Date().toISOString(), themes };
}

const CDN_BASE = cdnBase();

const cssUrlFor = (id) => `${CDN_BASE}/themes/${id}/${id}.theme.css`;

const thumbnailUrlFor = (id, dir) => {
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('thumbnail.')) return `${CDN_BASE}/themes/${id}/${name}`;
    }
  } catch { /* fall through */ }
  return null;
};

/// Image assets the CSS references by bare filename: `{ "background.svg": url }`.
/// The client rewrites those filenames into these URLs at injection time.
const assetsFor = (id, dir) => {
  const assets = {};
  try {
    let count = 0;
    for (const name of readdirSync(dir)) {
      if (name.startsWith('thumbnail.')) continue;
      const ext = name.split('.').pop().toLowerCase();
      if (!ASSET_TYPES.has(ext)) continue;
      if (count >= MAX_ASSETS) break;
      assets[name] = `${CDN_BASE}/themes/${id}/${name}`;
      count += 1;
    }
  } catch { /* fall through */ }
  return assets;
};

/// Inline string overrides from strings.json, if the theme ships them.
const stringsFor = (dir) => {
  try {
    const { strings } = parseStringsJson(readFileSync(join(dir, 'strings.json'), 'utf8'));
    return Object.keys(strings).length ? strings : {};
  } catch {
    return {};
  }
};
// ---------------------------------------------------------------------- main

const isMain = import.meta.url === `file://${process.argv[1]}`;

if (isMain) {
  const mergeDownloads = !process.argv.includes('--no-counts');
  let counts = {};
  if (mergeDownloads) {
    try {
      counts = await fetchDownloadCounts();
      console.log(`jsDelivr reported counts for ${Object.keys(counts).length} theme file(s)`);
    } catch (error) {
      // Counts are additive metadata: a stats outage must never stop a new
      // theme from listing. Keep yesterday's numbers.
      try {
        counts = JSON.parse(readFileSync(join(process.cwd(), DOWNLOADS_FILE), 'utf8')) || {};
        console.log(`stats API unreachable (${error.message}); kept the last known counts`);
      } catch {
        console.log(`stats API unreachable (${error.message}); counts are zero this round`);
      }
    }
  }

  const catalog = buildCatalog({ counts });
  mkdirSync(join(process.cwd(), 'data'), { recursive: true });
  writeFileSync(join(process.cwd(), CATALOG_FILE), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(join(process.cwd(), DOWNLOADS_FILE), `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`catalog.json: ${catalog.themes.length} theme(s)`);
}
