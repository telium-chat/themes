// Mechanical checks for a submitted theme. Exit 0 passes; exit 1 fails with
// one reason per line on stdout. Dependency-free so CI runs it bare.
//
// The rules live here rather than in the workflow so the issue bot, the PR
// check and a local run all answer the same question. The moderation pass is
// a separate script on purpose: what is appropriate is a policy question,
// what is loadable is a format question.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkThemeUrls, themeMayReword } from './theme-policy.mjs';

export const MAX_THEME_BYTES = 512 * 1024;
export const MAX_THUMBNAIL_BYTES = 200 * 1024;
export const THUMBNAIL_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg']);
/// Assets a theme may ship — images (backgrounds, textures) and font files
/// for `@font-face`: referenced from the CSS by bare filename, served through
/// the catalog as absolute URLs. Fonts ship here rather than loading from a
/// font CDN, because the client lets themes fetch only from this catalog.
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
export const MAX_ASSETS = 10;
export const IMAGE_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']);
export const FONT_TYPES = new Set(['woff2', 'woff', 'ttf', 'otf']);
export const ASSET_TYPES = new Set([...IMAGE_TYPES, ...FONT_TYPES]);
/// The theme's string overrides: a flat object of UI-key to text. Which keys
/// exist is the running build's business (unknown keys are dropped at apply
/// time); here it is shape and size only.
export const MAX_STRINGS_BYTES = 16 * 1024;
export const MAX_STRINGS = 400;
export const MAX_STRING_KEY = 120;
export const MAX_STRING_VALUE = 200;
const STRING_KEY = /^[A-Za-z0-9._-]{1,120}$/;

/// Parses and shape-checks strings.json — flat object, known-shape keys,
/// short string values. Returns `{ strings, errors }`.
export function parseStringsJson(rawText) {
  const errors = [];
  if (rawText === undefined) return { strings: {}, errors };
  if (typeof rawText !== 'string' || rawText.length > MAX_STRINGS_BYTES) {
    return { strings: {}, errors: [`strings.json is missing or over the ${MAX_STRINGS_BYTES}-byte cap.`] };
  }
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch {
    return { strings: {}, errors: ['strings.json is not valid JSON.'] };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { strings: {}, errors: ['strings.json must be a flat object of key to string.'] };
  }
  const strings = {};
  let count = 0;
  for (const [key, value] of Object.entries(doc)) {
    if (count >= MAX_STRINGS) {
      errors.push(`strings.json holds more than ${MAX_STRINGS} entries; the rest were dropped.`);
      break;
    }
    if (!STRING_KEY.test(key)) {
      errors.push(`strings.json key "${key.slice(0, 40)}" — use letters, digits, dots, underscores, hyphens (max ${MAX_STRING_KEY} chars).`);
      continue;
    }
    if (typeof value !== 'string' || !value) {
      errors.push(`strings.json value for "${key}" must be a non-empty string.`);
      continue;
    }
    if (!themeMayReword(key)) {
      errors.push(`strings.json rewords "${key}", which themes may not change (security, sign-in and safety wording, shared buttons, and the theme's own off switch stay as Telium wrote them).`);
      continue;
    }
    strings[key] = value.length > MAX_STRING_VALUE ? `${value.slice(0, MAX_STRING_VALUE - 1)}…` : value;
    count += 1;
  }
  return { strings, errors };
}

const META_LIMITS = { name: 64, author: 64, description: 400, version: 32, license: 64 };
const MAX_TAGS = 8;

/// The BetterDiscord header: the first `/** ... *​/` block, one `@key value`
/// per line. Kept byte-for-byte compatible with the client's
/// `web/src/lib/themes.js` parser — a theme the server accepts must parse
/// the same way on the device.
export function parseThemeMeta(css) {
  if (typeof css !== 'string' || !css.trim()) return null;
  const block = css.match(/\/\*\*([\s\S]*?)\*\//);
  if (!block || css.indexOf('/**') > 200) return null;
  const meta = {};
  for (const line of block[1].split(/\r?\n/)) {
    const match = line.match(/^\s*\**\s*@([A-Za-z][A-Za-z-]*)\s+(.+?)\s*$/);
    if (!match) continue;
    const [, key, value] = match;
    if (meta[key] === undefined) meta[key] = value;
  }
  if (typeof meta.tags === 'string') {
    meta.tags = meta.tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, MAX_TAGS);
    if (!meta.tags.length) delete meta.tags;
  }
  for (const [key, cap] of Object.entries(META_LIMITS)) {
    if (meta[key] === undefined) continue;
    if (typeof meta[key] !== 'string' || !meta[key].trim()) { delete meta[key]; continue; }
    if (meta[key].length > cap) meta[key] = `${meta[key].slice(0, cap - 1)}…`;
  }
  if (!meta.name || !meta.author || !meta.description) return null;
  return meta;
}

export function validId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{2,39}$/.test(id) && !id.includes('--');
}

/// Mechanical CSS checks — the "is it even CSS?" layer that needs no AI and
/// no network, so it runs on every path (issue bot, PR check, catalog build).
/// The AI code review in moderate-theme.mjs sits on top of this and judges
/// whether working syntax styles anything a reader of Telium would see.
export function lintCss(css) {
  if (typeof css !== 'string' || !css.trim()) return ['the file is empty'];

  const issues = [];

  // An unterminated /* swallows the rest of the file into one comment. The
  // LAST open marker is the test: the BetterDiscord header is itself a
  // closed comment, so "the first /* has a */ somewhere" proves nothing.
  const lastOpen = css.lastIndexOf('/*');
  if (lastOpen !== -1 && css.indexOf('*/', lastOpen + 2) === -1) {
    issues.push('a /* comment is never closed, so everything after it is commented out');
  }
  // Blank out comments (keeping offsets meaningless but the rest intact).
  const stripped = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (m) => m.replace(/[^\n]/g, ' '));

  if (/<\/?style|<!doctype|<html[\s>]/i.test(stripped)) {
    issues.push('the file contains HTML tags — it must be pure CSS');
  }
  if (css.includes('```')) {
    issues.push('the file contains markdown fences — submit the CSS itself, not the code block around it');
  }

  // Walk the stripped text: track braces outside strings, and catch strings
  // that run past a newline (CSS forbids unescaped newlines inside strings).
  let depth = 0;
  let inString = null;
  let line = 1;
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === '\n') {
      line += 1;
      if (inString) { issues.push(`line ${line - 1}: a quoted string runs past the end of its line`); inString = null; }
      continue;
    }
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) { issues.push(`line ${line}: a } closes a block that was never opened`); depth = 0; }
    }
  }
  if (inString) issues.push('a quoted string is never closed');
  if (depth > 0) issues.push(`${depth} { block${depth === 1 ? ' is' : 's are'} never closed`);

  // At least one declaration of the shape `property: value;` must exist —
  // a theme that only has selectors and empty blocks changes nothing.
  if (!/[-a-zA-Z]+\s*:\s*[^;{}\s][^;{}]*;/.test(stripped)) {
    issues.push('the file contains no declarations (no `property: value;`), so it cannot change anything');
  }

  return issues;
}

/// Validates one theme directory: `themes/<id>/<id>.theme.css` plus optional
/// thumbnail. Returns `{ ok, errors: [], meta }`.
export function validateThemeDir(dir, id) {
  const errors = [];
  if (!validId(id)) errors.push(`"${id}" is not a valid theme id: lowercase letters, digits and single hyphens, 3 to 40 characters.`);

  const cssPath = join(dir, `${id}.theme.css`);
  let css;
  try {
    const stat = statSync(cssPath);
    if (stat.size > MAX_THEME_BYTES) {
      errors.push(`The theme file is ${stat.size} bytes; the cap is ${MAX_THEME_BYTES}.`);
    }
    css = readFileSync(cssPath, 'utf8');
  } catch {
    errors.push(`Missing themes/${id}/${id}.theme.css — the file must be named after the folder.`);
    return { ok: false, errors, meta: null };
  }

  const meta = parseThemeMeta(css);
  if (!meta) {
    errors.push('The file has no readable BetterDiscord header. It must start with a /** ... */ block containing @name, @author and @description.');
    return { ok: false, errors, meta: null };
  }

  // A header on top of broken CSS is still a broken theme; lint before the
  // thumbnail walk so syntax problems surface alongside the format errors.
  for (const problem of lintCss(css)) errors.push(problem);

  // The client refuses any theme that fetches from outside this catalog (an
  // outside host sees the IP and online times of everyone wearing it) or
  // uses @import; say so here instead of shipping a theme that never applies.
  const policy = checkThemeUrls(css);
  if (policy.imports) {
    errors.push('The theme uses @import, which Telium does not allow. Put the imported CSS into the theme file itself.');
  }
  if (policy.blocked.length) {
    errors.push(`The theme loads files from ${policy.blocked.join(', ')}. Telium only lets themes load files from this catalog: ship images and fonts in the theme folder and reference them by filename, or embed them as data: URLs.`);
  }

  for (const key of ['name', 'author', 'description']) {
    if (!meta[key]) errors.push(`The header is missing @${key}.`);
  }
  if (meta.version && !/^\d+\.\d+(\.\d+)?(-[\w.]+)?$/.test(meta.version)) {
    errors.push(`@version "${meta.version}" is not a version like 1.2, 1.2.0 or 1.2.0-beta.1.`);
  }
  if (meta.website && !/^https:\/\//.test(meta.website)) {
    errors.push('@website must be an https URL.');
  }
  if (meta.authorLink && !/^https:\/\//.test(meta.authorLink)) {
    errors.push('@authorLink must be an https URL.');
  }

  try {
    let assetCount = 0;
    let sawStrings = false;
    for (const name of readdirSync(dir)) {
      const ext = name.split('.').pop().toLowerCase();
      if (name === `${id}.theme.css`) continue;
      if (THUMBNAIL_TYPES.has(ext) && name.startsWith('thumbnail.')) {
        if (statSync(join(dir, name)).size > MAX_THUMBNAIL_BYTES) {
          errors.push(`${name} is over the ${MAX_THUMBNAIL_BYTES}-byte thumbnail cap.`);
        }
        continue;
      }
      if (name === 'strings.json') {
        sawStrings = true;
        const { errors: stringErrors } = parseStringsJson(readFileSync(join(dir, name), 'utf8'));
        errors.push(...stringErrors);
        continue;
      }
      if (ASSET_TYPES.has(ext)) {
        assetCount += 1;
        if (assetCount > MAX_ASSETS) {
          errors.push(`More than ${MAX_ASSETS} assets (images and fonts) — drop a few or merge them.`);
          continue;
        }
        if (statSync(join(dir, name)).size > MAX_ASSET_BYTES) {
          errors.push(`${name} is over the ${MAX_ASSET_BYTES / 1024 / 1024}MB asset cap.`);
        }
        continue;
      }
      errors.push(`Unexpected file "${name}" — a theme directory holds one .theme.css, at most one thumbnail, up to ${MAX_ASSETS} image or font assets, and optionally strings.json.`);
    }
    // A CSS that references a filename the folder does not ship would render
    // a broken background: check url() names against what is here.
    const shipped = new Set(readdirSync(dir));
    for (const match of css.matchAll(/url\(\s*(['"]?)([^'")\s]+)\1\s*\)/g)) {
      const ref = match[2];
      if (/^([a-z]+:)?\/\//i.test(ref) || ref.startsWith('data:') || ref.startsWith('#') || ref.startsWith('var(')) continue;
      const bare = ref.split('/').pop();
      if (!shipped.has(bare)) {
        errors.push(`The CSS references "${ref}" but that file is not in the theme folder — ship it alongside the .theme.css.`);
      }
    }
  } catch { /* readdir errors surface through the missing-file path above */ }

  return { ok: errors.length === 0, errors, meta };
}

const usage = () => {
  console.error('usage: node scripts/validate-theme.mjs themes/<id>   (or --all themes/)');
};

// ---------------------------------------------------------------------- main

/// Guarded so importing this module (the other scripts do) never runs the CLI.
const isMain = import.meta.url === `file://${process.argv[1]}`;

if (isMain) {
  const args = process.argv.slice(2);

  if (args[0] === '--all') {
    const root = args[1] || 'themes';
    let failures = 0;
    let count = 0;
    for (const id of readdirSync(root).sort()) {
      const dir = join(root, id);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch { continue; }
      count += 1;
      const result = validateThemeDir(dir, id);
      if (!result.ok) {
        failures += 1;
        console.log(`themes/${id}:`);
        for (const error of result.errors) console.log(`  - ${error}`);
      }
    }
    console.log(`validated ${count} theme${count === 1 ? '' : 's'}, ${failures} failed`);
    process.exit(failures ? 1 : 0);
  }

  if (!args[0]) {
    usage();
    process.exit(2);
  }

  const id = args[0].split('/').pop();
  const result = validateThemeDir(args[0], id);
  for (const error of result.errors) console.log(`- ${error}`);
  if (result.ok) {
    console.log(`themes/${id} is valid (@name: ${result.meta.name} by ${result.meta.author})`);
    process.exit(0);
  }
  process.exit(1);
}
